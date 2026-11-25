// `get`: reading a card for its owner or a verifier (TODO-064), without printing (TODO-066).
import { NetworkTimestamp } from 'symbol-sdk/symbol';
import { baseCallsign } from '../../src/directory/callsign.js';
import type { QslCardData, QslCardView } from '../../src/qsl/types.js';
import { adifBandFor, adifBandForFrequency, adifFieldsLeftOut, qslCardDataToAdifRecord } from '../adif.js';
import { getPendingQslCard, getQslCard } from '../apiClient.js';
import { pendingDeadlineUtc } from '../approvalNotice.js';
import { checkAttestations, type AttestationCheck } from '../attestationCheck.js';
import { cardVerificationNotes, strictCardData } from '../cardVerification.js';
import { quoted } from '../displaySafe.js';
import { getFacade, type SymbolNetwork } from '../facade.js';
import type { JudgedAt, TrustedAttestor } from '../attestationJudgment.js';
import { loadTrustedAttestors, trustedAttestorsPath } from '../trustedAttestors.js';
import { assertFreshCheck, networkTimestampToIso, type CheckedServer } from './common.js';

export type StrictReading = ReturnType<typeof strictCardData>;

/** A card as the server reports it, with what a verifier must weigh (TODO-064). */
export interface CardReading {
  card: QslCardView;
  /** For an approved card only: the strict decoding of its message bytes, or why it fails. */
  strict?: StrictReading;
  /** Notes about the strictly decoded data (QSO time, prefixes/suffixes, same base callsign). */
  verifierNotes: string[];
}

/**
 * Reads card `cardId`. An approved card must say it is on the server's checked network (TODO-064
 * (6)); its message bytes are decoded strictly, and only strictly decoded data gets verifier notes.
 */
export async function readCard(server: CheckedServer, cardId: string): Promise<CardReading> {
  assertFreshCheck(server);
  const card = await getQslCard(server.serverUrl, cardId);
  let strict: StrictReading | undefined;
  if (card.state === 'approved') {
    if (card.network !== server.network) {
      throw new Error(
        `The server reports this card on ${card.network === undefined ? 'no network' : quoted(card.network)}, but this command is for ${server.network}`,
      );
    }
    strict = strictCardData(card);
  }
  // Only about the strictly decoded data: a lenient reading is not what the card's bytes say.
  const verifierNotes =
    strict !== undefined && !('problem' in strict)
      ? cardVerificationNotes(strict.data, confirmedAtMs(card, server.network))
      : [];
  return { card, ...(strict !== undefined ? { strict } : {}), verifierNotes };
}

/**
 * The confirmation time (Unix ms) of an approved card, from the server-reported network timestamp;
 * undefined when missing, malformed or in the future.
 */
export function confirmedAtMs(card: QslCardView, network: SymbolNetwork): number | undefined {
  const timestamp = card.confirmedAtTimestamp;
  if (timestamp === undefined || !/^\d{1,20}$/.test(timestamp)) return undefined;
  const timeMs = getFacade(network)
    .network.toDatetime(new NetworkTimestamp(BigInt(timestamp)))
    .getTime();
  return Number.isFinite(timeMs) && timeMs <= Date.now() ? timeMs : undefined;
}

/**
 * A pending card's approval deadline as ISO 8601 UTC, read from `GET /qsl/:hash/pending`, or why it
 * can't be (gone from the node's partial cache, a server on another network, a malformed value).
 * Display only: nothing is signed with it.
 */
export async function pendingCardDeadline(
  server: CheckedServer,
  cardId: string,
): Promise<{ readonly utc: string } | { readonly reason: string }> {
  assertFreshCheck(server);
  try {
    const pending = await getPendingQslCard(server.serverUrl, cardId);
    // Inside the try too: the server's pending JSON is unchecked, and a body such as `null` must not crash get.
    return pendingDeadlineUtc(server.params.network, server.network, pending.deadline, (timestamp) =>
      networkTimestampToIso(getFacade(server.network), timestamp),
    );
  } catch {
    return { reason: 'the server did not return it' };
  }
}

/** The attestation judgment of one of a card's callsigns for the account that signed it. */
export type CallsignJudgment = { label: 'fromCallsign' | 'toCallsign'; callsign: unknown } & (
  | { kind: 'unjudgeable' }
  | { kind: 'judged'; base: string; check: AttestationCheck }
  | { kind: 'failed'; base: string; error: string }
);

/** Whether an approved card's callsigns were attested when it was confirmed. */
export type CardAttestations =
  /** Not an approved card with both keys, or no trusted attestors: nothing to say. */
  | { kind: 'none' }
  /**
   * The card failed the strict check: its callsigns are not judged, since what the server decoded is
   * not what the card's bytes say (security-critic, TODO-064). They stay UNVERIFIED.
   */
  | { kind: 'strictFailed' }
  /** Trusted attestors exist, but the server gave no usable confirmation height and time. */
  | { kind: 'noUsableTime' }
  | { kind: 'judged'; judgments: CallsignJudgment[] };

/**
 * For an approved card read by {@link readCard}, whether its callsigns were attested for the signing
 * keys when the card was confirmed (design study §3.7: judged at the confirmation's height and
 * time), against the attestors the user trusts. Only the strictly decoded callsigns are judged,
 * never the server's leniently decoded `data`.
 */
export async function judgeCardAttestations(server: CheckedServer, reading: CardReading): Promise<CardAttestations> {
  assertFreshCheck(server);
  const { card, strict } = reading;
  if (card.state !== 'approved' || card.issuerPublicKey === undefined || card.approverPublicKey === undefined) {
    return { kind: 'none' };
  }
  if (strict === undefined || 'problem' in strict) return { kind: 'strictFailed' };
  const data = strict.data;
  const trusted = loadTrustedAttestors(trustedAttestorsPath(server.network));
  const height = card.confirmedAtHeight;
  const timeMs = confirmedAtMs(card, server.network);
  // A missing, malformed or future confirmation time can't be judged at: say so rather than nothing.
  if (height === undefined || !/^\d{1,20}$/.test(height) || timeMs === undefined) {
    return trusted.length > 0 ? { kind: 'noUsableTime' } : { kind: 'none' };
  }
  if (trusted.length === 0) return { kind: 'none' };
  const at = { height: BigInt(height), timeMs };
  return {
    kind: 'judged',
    judgments: [
      await judgeCallsign(server, {
        trusted,
        label: 'fromCallsign',
        publicKey: card.issuerPublicKey,
        callsign: data.fromCallsign,
        at,
      }),
      await judgeCallsign(server, {
        trusted,
        label: 'toCallsign',
        publicKey: card.approverPublicKey,
        callsign: data.toCallsign,
        at,
      }),
    ],
  };
}

/**
 * Whether `callsign` (as written on a card) is attested for `publicKey` at `at` by the `trusted`
 * attestors. A callsign whose base can't be told is never judged; a failed lookup is reported, not
 * thrown. Shared by `get` (at the card's confirmation) and `approve` (now).
 */
export async function judgeCallsign(
  server: CheckedServer,
  params: {
    trusted: readonly TrustedAttestor[];
    label: CallsignJudgment['label'];
    publicKey: string;
    callsign: unknown;
    at: JudgedAt;
  },
): Promise<CallsignJudgment> {
  assertFreshCheck(server);
  const { label, callsign } = params;
  const base = typeof callsign === 'string' ? baseCallsign(callsign) : undefined;
  if (base === undefined) return { label, callsign, kind: 'unjudgeable' };
  try {
    const check = await checkAttestations({
      serverUrl: server.serverUrl,
      facade: getFacade(server.network),
      network: server.network,
      stationPublicKey: params.publicKey,
      callsign: base,
      at: params.at,
      trusted: params.trusted,
    });
    return { label, callsign, kind: 'judged', base, check };
  } catch (error) {
    return { label, callsign, kind: 'failed', base, error: error instanceof Error ? error.message : 'error' };
  }
}

/** What an ADIF export of strictly decoded card data writes, and what it has to leave out. */
export interface AdifExport {
  record: string;
  band: { kind: 'ok' } | { kind: 'missing' } | { kind: 'disagrees'; band: string; frequencyBand: string };
  /** ADIF fields left out because they are not printable ASCII. */
  leftOut: string[];
}

/** The ADIF record of strictly decoded card data (TODO-055, TODO-064 (8)). */
export function adifExportOf(data: QslCardData): AdifExport {
  const band = adifBandFor(data);
  const frequencyBand = band === undefined ? undefined : adifBandForFrequency(data.frequencyMhz);
  return {
    record: qslCardDataToAdifRecord(data),
    band:
      band === undefined
        ? { kind: 'missing' }
        : frequencyBand !== undefined && frequencyBand !== band
          ? { kind: 'disagrees', band, frequencyBand }
          : { kind: 'ok' },
    leftOut: adifFieldsLeftOut(data),
  };
}
