import { createHash } from 'node:crypto';
import { canonicalUtcSeconds } from '../directory/attestation.js';
import { assertApprovableQslCardData } from '../qsl/message.js';
import type { QslCardData } from '../qsl/types.js';
import { isAdifBand, isAdifMode } from './adifValues.js';

// The messages of log records and acknowledgements (FR-6, TODO-048, design study
// docs/architecture/design-study-log-records.md §3.2). Pure and symbol-sdk-free, shared by the CLI
// (which builds, verifies and judges them) and the server (which checks their shape before
// relaying), so both read the same bytes the same way.

const PLAIN_MESSAGE_MARKER = 0;
const RECORD_TYPE = 'symqsl-log-v1';
const ACK_TYPE = 'symqsl-ack-v1';
const ACK_REVOKE_TYPE = 'symqsl-ack-revoke-v1';

/** The most entries one aggregate holds (design study §3.1); positions are 0 to one less. */
export const MAX_LOG_ENTRIES = 25;
/** The longest message the public networks accept in a transfer. */
export const MAX_LOG_MESSAGE_BYTES = 1024;

/** One station's record of a QSO. Values are canonical (see {@link encodeLogMessage}). */
export interface LogRecord extends QslCardData {
  kind: 'record';
  /** ADIF submode, when logged. */
  submode?: string;
}

/** Which record an acknowledgement or its revocation is about. */
export interface LogTarget {
  /** Hash of the aggregate the record is in, uppercase hex. */
  aggregate: string;
  /** The record's position in that aggregate, from 0. */
  index: number;
}

export interface LogAck extends LogTarget {
  kind: 'ack';
  /** {@link logMessageHash} of the record's message. */
  messageHash: string;
}

/** Withdraws an acknowledgement, for good. */
export interface LogAckRevoke extends LogTarget {
  kind: 'ack-revoke';
}

export type LogMessage = LogRecord | LogAck | LogAckRevoke;
export type LogMessageKind = LogMessage['kind'];

const TYPE_OF_KIND: Readonly<Record<LogMessageKind, string>> = {
  record: RECORD_TYPE,
  ack: ACK_TYPE,
  'ack-revoke': ACK_REVOKE_TYPE,
};
const KINDS = Object.keys(TYPE_OF_KIND) as LogMessageKind[];

const HASH = /^[0-9A-F]{64}$/;
// Decoded JSON may hold anything here, and RegExp.test would turn an array of one string into that string.
const isHash = (value: unknown): boolean => typeof value === 'string' && HASH.test(value);
/** Upper case only, so one QSO is always written the same way; `/` for portable designators. */
const LOGGED_CALLSIGN = /^[A-Z0-9/]{3,32}$/;

/** Fields that hold numbers: free text here would be published for good without anyone noticing. */
const NUMBER_FIELDS = {
  frequencyMhz: /^\d{1,7}(?:\.\d{1,9})?$/,
  dxccEntity: /^\d{1,3}$/,
  cqZone: /^\d{1,2}$/,
  ituZone: /^\d{1,2}$/,
} as const satisfies Partial<Record<keyof LogRecord, RegExp>>;

/** The record's fields after `type`, in the one order they are written. */
const RECORD_FIELDS = [
  'fromCallsign',
  'toCallsign',
  'qsoDateTimeUtc',
  'band',
  'mode',
  'submode',
  'rstSent',
  'rstReceived',
  'gridLocator',
  'comment',
  'frequencyMhz',
  'dxccEntity',
  'cqZone',
  'ituZone',
] as const satisfies readonly (keyof LogRecord)[];
// Fails to compile when QslCardData gains a field that RECORD_FIELDS lacks: it would be dropped silently.
type MissingRecordField = Exclude<keyof LogRecord, 'kind' | (typeof RECORD_FIELDS)[number]>;
const noMissingField: MissingRecordField extends never ? true : never = true;
void noMissingField;

function assertRecord(record: LogRecord): void {
  const { submode } = record;
  // Known fields only: decoding refuses the others by comparing bytes, without quoting their names.
  const card: unknown = Object.fromEntries(
    RECORD_FIELDS.filter((field) => field !== 'submode').map((field) => [field, record[field]]),
  );
  // The same rules as a QSL card's: known string fields, printable ASCII outside `comment`, nothing blank.
  assertApprovableQslCardData(card);
  // An empty optional field would be a second way to write an absent one.
  if (card.gridLocator === '' || card.comment === '') {
    throw new Error('log record fields "gridLocator" and "comment" must not be empty when present');
  }
  // JSON can carry half of a surrogate pair as an escape, which readers do not agree on.
  if (/\p{Cs}/u.test(card.comment ?? '')) throw new Error('log record field "comment" is not valid text');
  for (const [field, pattern] of Object.entries(NUMBER_FIELDS) as [keyof typeof NUMBER_FIELDS, RegExp][]) {
    const value = card[field];
    if (value !== undefined && !pattern.test(value)) throw new Error(`log record field "${field}" is not a number`);
  }
  for (const field of ['fromCallsign', 'toCallsign'] as const) {
    if (!LOGGED_CALLSIGN.test(card[field])) {
      throw new Error(`log record field "${field}" must be 3-32 upper-case letters, digits or "/"`);
    }
  }
  canonicalUtcSeconds(card.qsoDateTimeUtc, 'log record field "qsoDateTimeUtc"');
  if (!isAdifBand(card.band)) throw new Error('log record field "band" is not an ADIF band');
  if (!isAdifMode(card.mode, submode)) throw new Error('log record fields "mode" and "submode" are not an ADIF mode');
}

function assertTarget(target: LogTarget): void {
  if (!isHash(target.aggregate)) throw new Error('"aggregate" must be 64 upper-case hex digits');
  if (!Number.isInteger(target.index) || target.index < 0 || target.index >= MAX_LOG_ENTRIES) {
    throw new Error(`"index" must be an integer from 0 to ${MAX_LOG_ENTRIES - 1}`);
  }
}

/** The message's fields in their one order, after checking them. */
function canonicalFields(message: LogMessage): [string, string | number][] {
  switch (message.kind) {
    case 'record':
      assertRecord(message);
      return RECORD_FIELDS.flatMap((field) => {
        const value = message[field];
        return value === undefined ? [] : [[field, value]];
      });
    case 'ack':
      assertTarget(message);
      if (!isHash(message.messageHash)) throw new Error('"messageHash" must be 64 upper-case hex digits');
      return [
        ['aggregate', message.aggregate],
        ['index', message.index],
        ['messageHash', message.messageHash],
      ];
    case 'ack-revoke':
      assertTarget(message);
      return [
        ['aggregate', message.aggregate],
        ['index', message.index],
      ];
  }
}

/**
 * The one encoding of a message: `0x00` + JSON with `type` first and the fields in a fixed order.
 * Throws for values that are not canonical, so nothing is signed that the other side would refuse.
 */
export function encodeLogMessage(message: LogMessage): Uint8Array {
  const json = JSON.stringify(Object.fromEntries([['type', TYPE_OF_KIND[message.kind]], ...canonicalFields(message)]));
  const bytes = new Uint8Array([PLAIN_MESSAGE_MARKER, ...new TextEncoder().encode(json)]);
  if (bytes.length > MAX_LOG_MESSAGE_BYTES) {
    throw new Error(`log message is ${bytes.length} bytes, over the limit of ${MAX_LOG_MESSAGE_BYTES}`);
  }
  return bytes;
}

/**
 * Which kind of log message `bytes` claims to be, from its first field only. The encoding puts
 * `type` first, so bytes without this start can never decode strictly. For telling ordinary transfers
 * from entries that need checking; it says nothing about validity.
 */
export function claimedLogMessageKind(bytes: Uint8Array): LogMessageKind | undefined {
  return KINDS.find((kind) => {
    const start = Buffer.from(`\0{"type":${JSON.stringify(TYPE_OF_KIND[kind])}`, 'utf8');
    return bytes.length > start.length && start.equals(bytes.subarray(0, start.length));
  });
}

/**
 * Strictly decodes a log message: valid UTF-8, a known type, only that type's fields with canonical
 * values, and re-encoding must reproduce the bytes (which rules out duplicate keys, another order or
 * extra whitespace). Throws otherwise, never quoting the sender's bytes.
 */
export function decodeLogMessageStrict(bytes: Uint8Array): LogMessage {
  const kind = claimedLogMessageKind(bytes);
  if (kind === undefined) throw new Error('not a symqsl log message');
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(1)));
  } catch {
    // Not the parser's message, which would quote the sender's bytes.
    throw new Error('log message is not valid JSON in UTF-8');
  }
  // The start of the bytes makes it an object; unknown fields fail the comparison below, since the
  // encoding writes known ones only.
  const { type: _type, ...fields } = parsed as Record<string, unknown>;
  const message = { ...fields, kind } as LogMessage;
  if (!Buffer.from(encodeLogMessage(message)).equals(bytes)) {
    throw new Error('log message is not in canonical form (e.g. unknown or duplicate fields, or extra whitespace)');
  }
  return message;
}

/** What an acknowledgement's `messageHash` holds: SHA3-256 of the record's whole message, uppercase hex. */
export function logMessageHash(message: Uint8Array): string {
  return createHash('sha3-256').update(message).digest('hex').toUpperCase();
}
