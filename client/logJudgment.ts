import { baseCallsign } from '../src/directory/callsign.js';
import { logMessageHash, type LogRecord } from '../src/log/message.js';
import type { JudgedAt } from './attestationJudgment.js';
import { MAX_QSO_AHEAD_MS, QSO_BEFORE_CONFIRMATION_NOTE_MS } from './cardVerification.js';
import type { VerifiedLogAggregate } from './logAggregate.js';

// How a log record stands (FR-6, TODO-048, design study
// docs/architecture/design-study-log-records.md §4.2), judged only from aggregates checked locally
// (`verifyConfirmedLogAggregate`) and from the attestors the user trusts. Pure, so every row of the
// table is tested.

/**
 * Whether a trusted attestor attests `publicKey` as `callsign` (a base callsign) at a moment.
 * `unknown`: no attestation was found, but an attestor could not be fully checked.
 */
export type AttestedAt = (
  publicKey: string,
  callsign: string,
  at: Required<JudgedAt>,
) => 'attested' | 'not-attested' | 'unknown';

export type LogRecordState =
  /** No acknowledgement by the station the record is addressed to. */
  | 'unconfirmed'
  /** The holders of both keys agreed on the QSO. */
  | 'key-confirmed'
  /** Both keys were also attested for their callsigns when each of them signed. */
  | 'callsign-confirmed'
  /** The acknowledgement was withdrawn. */
  | 'revoked'
  /** What was found cannot settle it. */
  | 'undeterminable';

/** One confirmed entry: where it is, who signed it and when. */
export interface ConfirmedEntry {
  aggregate: string;
  index: number;
  signerPublicKey: string;
  height: bigint;
  timestampMs: number;
}

export interface LogRecordJudgment {
  state: LogRecordState;
  /** The acknowledgement the state rests on, or the earliest one. */
  ack?: ConfirmedEntry;
  /** Every revocation of the acknowledgement, whether or not it counts. */
  revocations: ConfirmedEntry[];
  /**
   * Callsign-confirmed although revoked, because the revoking key was not attested then: shown as a
   * note, and never exported as received (design study §5.7).
   */
  unattestedRevocation: boolean;
  /** An attestor could not be checked, so the state might be higher than shown. */
  attestationsIncomplete: boolean;
  /** The server reported heights or times that cannot be true, so the state is `undeterminable`. */
  contradictoryReports: boolean;
  /** False while an entry the state rests on is above the finalized height. */
  final: boolean;
}

/** The record at `index`, or `undefined` when the aggregate holds none there. */
export function logRecordAt(
  aggregate: VerifiedLogAggregate,
  index: number,
): { record: LogRecord; recipientAddress: string; message: Uint8Array } | undefined {
  if (!Number.isInteger(index) || index < 0) return undefined;
  const entry = aggregate.entries.at(index);
  if (entry?.decoded.kind !== 'record') return undefined;
  return { record: entry.decoded, recipientAddress: entry.recipientAddress, message: entry.message };
}

const byConfirmation = (a: ConfirmedEntry, b: ConfirmedEntry): number =>
  a.height < b.height ? -1 : a.height > b.height ? 1 : a.timestampMs - b.timestampMs;

/**
 * Judges the record at `index` of `aggregate`, following the table of design study §4.2 row by row.
 * `responses` may hold any verified aggregates; only entries from the record's recipient to its
 * signer that name this very record count. `responsesComplete` must be false when the search for
 * them failed or was cut short: a revocation could then be missing, so nothing is called confirmed.
 */
export function judgeLogRecord(input: {
  aggregate: VerifiedLogAggregate;
  index: number;
  responses: readonly VerifiedLogAggregate[];
  responsesComplete: boolean;
  attestedAt: AttestedAt;
  finalizedHeight: bigint;
}): LogRecordJudgment {
  const { aggregate, index, finalizedHeight } = input;
  const target = logRecordAt(aggregate, index);
  if (target === undefined) throw new Error('there is no log record at this position');
  const messageHash = logMessageHash(target.message);

  const acks: ConfirmedEntry[] = [];
  const revocations: ConfirmedEntry[] = [];
  const reported = new Map<string, VerifiedLogAggregate>();
  let contradictory = false;
  for (const response of input.responses) {
    if (response.signerAddress !== target.recipientAddress) continue;
    const entries = response.entries.flatMap(({ recipientAddress, decoded }, position) =>
      decoded.kind !== 'record' &&
      recipientAddress === aggregate.signerAddress &&
      decoded.aggregate === aggregate.hash &&
      decoded.index === index &&
      (decoded.kind !== 'ack' || decoded.messageHash === messageHash)
        ? [{ kind: decoded.kind, position }]
        : [],
    );
    if (entries.length === 0) continue;
    // The hash covers everything but the reported height and time. Two copies that differ there, or an
    // entry older than the record it names, cannot both be true: with a choice, a false report could
    // move a response to a moment when its key was, or was not, attested.
    const earlier = reported.get(response.hash);
    if (earlier !== undefined) {
      contradictory ||= earlier.height !== response.height || earlier.timestampMs !== response.timestampMs;
      continue;
    }
    reported.set(response.hash, response);
    contradictory ||= response.height < aggregate.height || response.timestampMs < aggregate.timestampMs;
    for (const { kind, position } of entries) {
      (kind === 'ack' ? acks : revocations).push({
        aggregate: response.hash,
        index: position,
        signerPublicKey: response.signerPublicKey,
        height: response.height,
        timestampMs: response.timestampMs,
      });
    }
  }
  acks.sort(byConfirmation);
  revocations.sort(byConfirmation);

  const result = (
    state: LogRecordState,
    ack: ConfirmedEntry | undefined,
    flags: { unattestedRevocation?: boolean; attestationsIncomplete?: boolean } = {},
  ): LogRecordJudgment => ({
    state,
    ...(ack === undefined ? {} : { ack }),
    revocations,
    unattestedRevocation: flags.unattestedRevocation ?? false,
    attestationsIncomplete: flags.attestationsIncomplete ?? false,
    contradictoryReports: contradictory,
    final: [aggregate, ...(ack === undefined ? [] : [ack]), ...revocations].every(
      (entry) => entry.height <= finalizedHeight,
    ),
  });

  const [earliest] = acks;
  if (contradictory || !input.responsesComplete) return result('undeterminable', earliest);
  if (acks.length === 0) return result('unconfirmed', undefined);

  const attested = (entry: Pick<ConfirmedEntry, 'signerPublicKey' | 'height' | 'timestampMs'>, callsign: string) => {
    const base = baseCallsign(callsign);
    // Only a base callsign can be attested; one that can't be told is attested by nobody.
    if (base === undefined) return 'not-attested';
    return input.attestedAt(entry.signerPublicKey, base, { height: entry.height, timeMs: entry.timestampMs });
  };
  const { fromCallsign, toCallsign } = target.record;
  const sender = attested(aggregate, fromCallsign);
  const answered = acks.map((ack) => ({ ack, by: attested(ack, toCallsign) }));

  const pair = sender === 'attested' ? answered.find(({ by }) => by === 'attested') : undefined;
  if (pair !== undefined) {
    const revokedBy = revocations.map((revocation) => attested(revocation, toCallsign));
    if (revokedBy.includes('attested')) return result('revoked', pair.ack);
    if (revokedBy.includes('unknown')) {
      return result('undeterminable', pair.ack, { attestationsIncomplete: true });
    }
    // Any revocation left was signed by a key no attestor vouched for then, e.g. a stolen one: it
    // can't undo what the attested station agreed to.
    return result('callsign-confirmed', pair.ack, { unattestedRevocation: revocations.length > 0 });
  }
  const attestationsIncomplete = sender !== 'not-attested' && answered.some(({ by }) => by !== 'not-attested');
  if (revocations.length > 0) {
    return result(attestationsIncomplete ? 'undeterminable' : 'revoked', earliest, { attestationsIncomplete });
  }
  return result('key-confirmed', earliest, { attestationsIncomplete });
}

/** What a reader must weigh about the times of a record and its acknowledgement (design study §4.2, §4.3). */
export function logRecordTimeNotes(
  record: LogRecord,
  recordConfirmedMs: number,
  ackConfirmedMs?: number,
): { recordedBeforeQso: boolean; lateAckDays?: number } {
  const qsoMs = Date.parse(record.qsoDateTimeUtc);
  const late = ackConfirmedMs === undefined ? 0 : ackConfirmedMs - qsoMs;
  return {
    // As far ahead as `assertUsableQsoDateTime` lets a sender's clock be.
    recordedBeforeQso: recordConfirmedMs + MAX_QSO_AHEAD_MS < qsoMs,
    ...(late > QSO_BEFORE_CONFIRMATION_NOTE_MS ? { lateAckDays: Math.floor(late / (24 * 60 * 60 * 1000)) } : {}),
  };
}
