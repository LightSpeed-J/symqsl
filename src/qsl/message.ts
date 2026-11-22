import type { QslCardData } from './types.js';

// Symbol transfer messages are raw bytes; a leading 0x00 byte is the network-wide convention
// (used by explorers and wallets) for "this message is plain UTF-8 text", as opposed to 0x01
// for messages encrypted with MessageEncoder.
const PLAIN_MESSAGE_MARKER = 0;

export function encodeQslMessage(data: QslCardData): Uint8Array {
  const json = JSON.stringify(data);
  return new Uint8Array([PLAIN_MESSAGE_MARKER, ...new TextEncoder().encode(json)]);
}

/**
 * Throws if `data`'s encoded message would exceed `maxBytes` (the network's transfer message limit).
 * The node rejects such a card only after its hash lock confirmed, forfeiting the bond (TODO-037).
 */
export function assertQslMessageFits(data: QslCardData, maxBytes: number): void {
  const size = encodeQslMessage(data).length;
  if (size > maxBytes) {
    throw new Error(
      `the encoded QSL card is ${size} bytes, over the network limit of ${maxBytes} (shorten comment or other fields)`,
    );
  }
}

export function decodeQslMessage(messageHex: string): QslCardData {
  const bytes = Uint8Array.from(Buffer.from(messageHex, 'hex'));
  if (bytes.length === 0) {
    throw new Error('QSL message is empty');
  }
  if (bytes[0] !== PLAIN_MESSAGE_MARKER) {
    throw new Error(`Unsupported QSL message marker byte: 0x${bytes[0].toString(16)}`);
  }
  const json = new TextDecoder().decode(bytes.subarray(1));
  return JSON.parse(json) as QslCardData;
}

const REQUIRED_STRING_FIELDS = [
  'fromCallsign',
  'toCallsign',
  'qsoDateTimeUtc',
  'band',
  'mode',
  'rstSent',
  'rstReceived',
] as const satisfies readonly (keyof QslCardData)[];
const OPTIONAL_STRING_FIELDS = [
  'gridLocator',
  'comment',
  'frequencyMhz',
  'dxccEntity',
  'cqZone',
  'ituZone',
] as const satisfies readonly (keyof QslCardData)[];

/**
 * Runtime shape check for decoded message JSON: `decodeQslMessage` only parses, so `null`, `[]` or
 * an object missing required fields would otherwise pass as `QslCardData`. Used where a card is
 * about to be acted on (the CLI's pre-approval check), not on the read path, which must keep
 * returning whatever is already on-chain.
 */
export function isQslCardData(value: unknown): value is QslCardData {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    REQUIRED_STRING_FIELDS.every((field) => typeof record[field] === 'string') &&
    OPTIONAL_STRING_FIELDS.every((field) => record[field] === undefined || typeof record[field] === 'string')
  );
}

// Fields that identify the QSO (callsigns, time, band, mode, reports, locator, zones…) must be
// printable ASCII, so what the approver reads on screen can't differ from what is signed via
// look-alike, zero-width or bidi characters. Only `comment` may carry other text (shown escaped).
const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;
const KNOWN_FIELDS = new Set<string>([...REQUIRED_STRING_FIELDS, ...OPTIONAL_STRING_FIELDS]);

/**
 * Strict decoding for the moment a card is about to be *approved*: the result is exactly what the
 * bytes mean to any reader, or an error. On top of {@link decodeQslMessage} it requires valid UTF-8
 * (no silent U+FFFD), no BOM, the {@link isQslCardData} shape with no unknown fields, printable
 * ASCII outside `comment`, non-blank required fields, and that re-encoding reproduces the bytes exactly — which also rules out
 * duplicate keys (parsers disagree on which one wins) and any whitespace/formatting variance
 * (security-critic finding, TODO-032 round 1, Medium).
 */
export function decodeQslMessageStrict(bytes: Uint8Array): QslCardData {
  if (bytes.length === 0 || bytes[0] !== PLAIN_MESSAGE_MARKER) {
    throw new Error('QSL message must start with the plain-text marker byte 0x00');
  }
  const json = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(1));
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    // Not the parser's message: it quotes the issuer's bytes, newlines included (TODO-035 (5)).
    throw new Error('QSL message is not valid JSON');
  }
  if (!isQslCardData(parsed)) {
    throw new Error('QSL message lacks required QSL card fields or has non-string fields');
  }
  // `QslCardData` has no index signature, so `Object.entries` would type the values as `any`.
  for (const [field, value] of Object.entries(parsed) as [string, string | undefined][]) {
    if (!KNOWN_FIELDS.has(field)) throw new Error(`QSL message has an unknown field ${JSON.stringify(field)}`);
    if (field !== 'comment' && !PRINTABLE_ASCII.test(value ?? '')) {
      throw new Error(`QSL message field "${field}" must be printable ASCII`);
    }
  }
  // A required field left empty (or blank) identifies nothing; the approver could only guess what
  // the card confirms (TODO-035 (7)).
  for (const field of REQUIRED_STRING_FIELDS) {
    if (parsed[field].trim() === '') throw new Error(`QSL message field "${field}" must not be empty`);
  }
  const reencoded = encodeQslMessage(parsed);
  if (reencoded.length !== bytes.length || reencoded.some((byte, index) => byte !== bytes[index])) {
    throw new Error('QSL message is not in canonical form (e.g. duplicate keys or extra whitespace)');
  }
  return parsed;
}

/**
 * The issuing side's counterpart of {@link decodeQslMessageStrict}: throws (with the same reason an
 * approver would give) unless `data` encodes to a message every conforming approver accepts. Run by
 * the CLI's `create` before anything is signed, since a card no one can approve forfeits its hash
 * lock bond when it expires (qa-critic finding, TODO-032 round 2, High).
 */
export function assertApprovableQslCardData(data: unknown): asserts data is QslCardData {
  if (!isQslCardData(data)) {
    throw new Error('QSL card data lacks required fields or has non-string fields');
  }
  decodeQslMessageStrict(encodeQslMessage(data));
}
