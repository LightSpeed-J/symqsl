import { baseCallsign } from '../src/directory/callsign.js';
import { decodeQslMessageStrict, encodeQslMessage } from '../src/qsl/message.js';
import type { QslCardData, QslCardView } from '../src/qsl/types.js';
import { quoted } from './displaySafe.js';

// What `get` checks for someone verifying a card they received (TODO-064; verification procedure
// docs/user-guide/verification-procedure.md). Pure, so every rule is tested. None of this makes the
// server's word evidence: it only stops `get` from showing as plain what a verifier must not accept.

/** A revocation can reach back at most this far (design study §3.4), so beyond it the gap matters. */
export const QSO_BEFORE_CONFIRMATION_NOTE_MS = 30 * 24 * 60 * 60 * 1000;

const HEX = /^(?:[0-9A-Fa-f]{2})+$/;

/**
 * Applies the approval-time rules (`decodeQslMessageStrict`) to the card's raw message, and checks
 * that the server's leniently decoded `data` is exactly what those bytes say (TODO-064 (1)).
 * Returns the strictly decoded data, or why the card fails the rules.
 */
export function strictCardData(
  card: Pick<QslCardView, 'data' | 'messageHex'>,
): { data: QslCardData } | { problem: string } {
  if (card.messageHex === undefined) return { problem: 'the server did not return the raw message (messageHex)' };
  if (!HEX.test(card.messageHex)) return { problem: 'the server returned a malformed messageHex' };
  const bytes = Uint8Array.from(Buffer.from(card.messageHex, 'hex'));
  let data: QslCardData;
  try {
    data = decodeQslMessageStrict(bytes);
  } catch (error) {
    return { problem: `the message fails the strict rules (${error instanceof Error ? error.message : 'error'})` };
  }
  // The server decodes `data` from those same bytes; if it disagrees, one of the two is not the card's.
  if (card.data === undefined || !Buffer.from(encodeQslMessage(card.data)).equals(Buffer.from(bytes))) {
    return { problem: "the server's decoded data differs from the raw message" };
  }
  return { data };
}

/**
 * The instant `text` names, if it is an RFC 3339 UTC date and time that exists — `Date.parse` rolls
 * 30 February or 24:00 over into the next day or month, which would hide a fabricated log entry
 * (security-critic, TODO-064).
 */
export function utcInstantMs(text: string): number | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?Z$/.exec(text);
  if (match === null) return undefined;
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map((part) => Number(part ?? '0'));
  // Not Date.UTC, which takes years 0-99 as 1900-1999.
  const back = new Date(0);
  back.setUTCFullYear(year, month - 1, day);
  back.setUTCHours(hour, minute, second);
  const exists =
    back.getUTCFullYear() === year &&
    back.getUTCMonth() === month - 1 &&
    back.getUTCDate() === day &&
    back.getUTCHours() === hour &&
    back.getUTCMinutes() === minute &&
    back.getUTCSeconds() === second;
  return exists ? Date.parse(text) : undefined;
}

/** How far ahead of this computer's clock a QSO may be: clocks differ by minutes, not by hours. */
export const MAX_QSO_AHEAD_MS = 5 * 60 * 1000;

/**
 * Refuses, before anything is signed, a card whose `qsoDateTimeUtc` is not a UTC date and time that
 * exists, or is still to come: `get` warns verifiers not to accept such a card, so it would lock a
 * bond for a record no one can use (QA, 2026-11-27; TODO-073 (7)).
 */
export function assertUsableQsoDateTime(data: QslCardData, nowMs = Date.now()): void {
  const qsoMs = utcInstantMs(data.qsoDateTimeUtc);
  if (qsoMs === undefined) {
    throw new Error(
      `qsoDateTimeUtc ${quoted(data.qsoDateTimeUtc)} is not a UTC date and time that exists ` +
        '(use YYYY-MM-DDTHH:MM:SSZ, e.g. 2026-09-12T10:00:00Z; convert local time to UTC first)',
    );
  }
  if (qsoMs > nowMs + MAX_QSO_AHEAD_MS) {
    throw new Error(
      `qsoDateTimeUtc ${quoted(data.qsoDateTimeUtc)} is in the future (this computer's clock says ` +
        `${new Date(nowMs).toISOString()}): convert local time to UTC first, and check the date and the clock`,
    );
  }
}

/**
 * Notes and warnings about an approved card's QSO data that a verifier must weigh (TODO-064 (2)–(4)),
 * one line each. `confirmedAtMs` is the confirmation time (Unix ms), when known. When it is not,
 * `deadlineMs`, the deadline both accounts signed, still bounds it: nothing confirms after it.
 */
export function cardVerificationNotes(
  data: QslCardData,
  confirmedAtMs: number | undefined,
  deadlineMs?: number,
): string[] {
  const notes: string[] = [];
  // (2) Attestations are judged at the confirmation, not at the QSO.
  const qsoMs = utcInstantMs(data.qsoDateTimeUtc);
  if (qsoMs === undefined) {
    notes.push(`WARNING: qsoDateTimeUtc ${quoted(data.qsoDateTimeUtc)} is not a UTC date and time.`);
  } else if (confirmedAtMs !== undefined) {
    if (qsoMs > confirmedAtMs) {
      notes.push(
        `WARNING: the QSO time (${data.qsoDateTimeUtc}) is after the card was confirmed ` +
          `(${new Date(confirmedAtMs).toISOString()}): the card cannot record a QSO that had not happened yet.`,
      );
    } else if (confirmedAtMs - qsoMs > QSO_BEFORE_CONFIRMATION_NOTE_MS) {
      const days = Math.floor((confirmedAtMs - qsoMs) / (24 * 60 * 60 * 1000));
      notes.push(
        `NOTE: the card was confirmed ${days} days after the QSO. Attestations are judged at the confirmation, ` +
          'so they do not show who held the callsigns at the QSO time.',
      );
    }
  }
  if (confirmedAtMs === undefined) {
    notes.push('WARNING: the server reported no usable confirmation time, so the QSO time was not compared with it.');
    if (qsoMs !== undefined && deadlineMs !== undefined && qsoMs > deadlineMs) {
      notes.push(
        `WARNING: the QSO time (${data.qsoDateTimeUtc}) is after the deadline both accounts signed ` +
          `(${new Date(deadlineMs).toISOString()}): the card cannot record a QSO that had not happened yet.`,
      );
    }
  }
  // (3) Only the base callsign can be attested; the rest is the station's own statement.
  const fromBase = baseCallsign(data.fromCallsign);
  const toBase = baseCallsign(data.toCallsign);
  for (const [label, callsign, base] of [
    ['fromCallsign', data.fromCallsign, fromBase],
    ['toCallsign', data.toCallsign, toBase],
  ] as const) {
    if (base === undefined) {
      notes.push(`NOTE: ${label} ${quoted(callsign)} has no single base callsign, so no attestation can cover it.`);
    } else if (base !== callsign.trim().toUpperCase()) {
      // Case alone is no prefix or suffix (baseCallsign uppercases; qa-critic, TODO-064).
      notes.push(
        `NOTE: ${label} ${quoted(callsign)}: only the base callsign ${base} can be attested; ` +
          "the prefix or suffix is the station's own statement.",
      );
    }
  }
  // (4) The same base callsign on both sides is no evidence of a QSO between two stations.
  if (fromBase !== undefined && fromBase === toBase) {
    notes.push(
      `WARNING: both callsigns have the base callsign ${fromBase}. One station can make such a card with two ` +
        'accounts; do not accept it as a QSO between two stations.',
    );
  }
  return notes;
}

/**
 * Loopback hosts, where the server runs on this machine: `localhost`, `127.x.x.x` and `[::1]` only
 * (`*.localhost` is not pinned to loopback by every resolver). A port forwarded from someone else's
 * server (an SSH tunnel) also looks local here: that is the user's own choice.
 */
function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return host === 'localhost' || /^127(?:\.\d{1,3}){3}$/.test(host) || host === '[::1]';
}

/**
 * Refuses a server URL that is not http(s) with a host (a typo such as `http:` or `http://` must not
 * turn into a request to some other name), and plain http to another machine on mainnet, where an
 * attacker on the path could take the signed hash lock and drop the card, forfeiting real XYM
 * (security-critic, TODO-089). Otherwise returns {@link plainHttpServerWarning}'s warning, if any.
 */
export function checkServerUrl(serverUrl: string, network: 'testnet' | 'mainnet'): string | undefined {
  let url: URL;
  try {
    url = new URL(serverUrl);
  } catch {
    throw new Error(`The server address ${quoted(serverUrl)} is not a URL; give it as https://<host>[:port]`);
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.hostname === '') {
    throw new Error(`The server address ${quoted(serverUrl)} must be http(s)://<host>[:port]`);
  }
  const warning = plainHttpServerWarning(serverUrl);
  if (warning !== undefined && network === 'mainnet') {
    throw new Error(
      `On mainnet, symqsl does not talk to a server on another machine over plain http (${quoted(url.origin)}): ` +
        'use its https:// address, or a server on this machine.',
    );
  }
  return warning;
}

/**
 * The warning every server-using command prints when `--server` (or `SYMQSL_SERVER_URL`) is plain
 * `http://` to a host not on this machine (TODO-089): anyone on the network path can read and change
 * the answers. Signed requests stay safe to send (a changed one fails its signature), and `approve`
 * rebuilds the card itself, but what the server reports (pending cards, callsign claims, `get`'s
 * verdict, the network's fees) is only as good as the path. Undefined for https, a loopback host, or
 * an unparsable URL ({@link checkServerUrl} refuses that).
 */
export function plainHttpServerWarning(serverUrl: string): string | undefined {
  let url: URL;
  try {
    url = new URL(serverUrl);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:' || isLoopbackHost(url.hostname)) return undefined;
  return (
    `WARNING: the server ${quoted(url.origin)} is reached over plain http and is not on this machine: anyone on ` +
    'the network path can read and change what it answers. Use an https:// address for a server on another machine.'
  );
}

/**
 * The note `get` adds for an approved card it has checked itself (TODO-072), when the server is not
 * on this machine: what is still only that server's report. Undefined for a loopback server; an
 * unparsable URL counts as remote.
 */
export function remoteServerReportNote(serverUrl: string): string | undefined {
  let hostname: string;
  try {
    hostname = new URL(serverUrl).hostname;
  } catch {
    hostname = '';
  }
  if (isLoopbackHost(hostname)) return undefined;
  return (
    'This server is not on this machine: it could report a card that was never confirmed, or a false time, or hide ' +
    'a revocation. Before accepting the card, check these through a server on ' +
    'your own machine (verification procedure §3.1) or directly with a node or a block explorer (§3.2).'
  );
}
