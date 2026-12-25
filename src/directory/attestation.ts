import { canonicalCallsign, metadataKey, type DirectoryNetwork } from './callsign.js';

// Third-party attestations of a callsign -> public key mapping (TODO-023, design study
// docs/architecture/design-study-log-matching-and-directory.md §3.4/§3.5): the value an attestor
// writes to a station's account (cosigned by the station), and the revocation an attestor sends to
// it. Pure and symbol-sdk-free, shared by the CLI (which builds, cosigns and judges them) and the
// server (which checks their shape before relaying), so both read the same bytes the same way.

const PLAIN_MESSAGE_MARKER = 0;
const ATTESTATION_TYPE = 'symqsl-attestation-v1';
const REVOCATION_TYPE = 'symqsl-revoke-v1';
/** RFC 3339 UTC to the second, the only form accepted for `validUntil` and `effectiveFrom`. */
const UTC_SECONDS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
/** What the attestor did to check the mapping: printable ASCII, 1-64 characters. */
const METHOD_PATTERN = /^[\x20-\x7e]{1,64}$/;
/** How far a revocation may reach back before its confirmation (design study §3.4). */
export const MAX_REVOCATION_BACKDATE_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * The heights a search for attestations and revocations may be bounded by (`toHeight`): 1 to 15
 * decimal digits, no leading zero. The bound matters: the Symbol REST gateway answers a height of
 * 2^63 or more with an empty list instead of an error, which would read as "no revocations".
 */
export const SEARCH_HEIGHT_PATTERN = /^[1-9]\d{0,14}$/;

export interface Attestation {
  network: DirectoryNetwork;
  callsign: string;
  method: string;
  /** RFC 3339 UTC to the second; the attestation holds up to and including this instant. */
  validUntil: string;
}

export interface Revocation {
  network: DirectoryNetwork;
  callsign: string;
  /** RFC 3339 UTC to the second. */
  effectiveFrom: string;
}

/** A canonical UTC timestamp (`YYYY-MM-DDTHH:MM:SSZ`) that is a real date, or throws. */
export function canonicalUtcSeconds(text: string, what: string): string {
  if (
    !UTC_SECONDS.test(text) ||
    Number.isNaN(Date.parse(text)) ||
    new Date(text).toISOString() !== `${text.slice(0, 19)}.000Z`
  ) {
    throw new Error(`${what} must be an RFC 3339 UTC time to the second, e.g. 2027-11-14T23:59:59Z`);
  }
  return text;
}

/**
 * The metadata key of an attestation: one key per callsign and `validUntil`, so an attestation is
 * always a new entry and never an update (design study §3.4: updates would need the whole XOR
 * history, and a server hiding a later update would make an old value look current).
 */
export function attestationKey(callsign: string, validUntil: string): bigint {
  return metadataKey(
    `symqsl/attestation/v1:${canonicalCallsign(callsign)}:${canonicalUtcSeconds(validUntil, 'validUntil')}`,
  );
}

function encodeJson(record: Record<string, string>): Uint8Array {
  return new Uint8Array([PLAIN_MESSAGE_MARKER, ...new TextEncoder().encode(JSON.stringify(record))]);
}

function parseJsonObject(bytes: Uint8Array, what: string): Record<string, unknown> {
  if (bytes.length === 0 || bytes[0] !== PLAIN_MESSAGE_MARKER) {
    throw new Error(`${what} must start with the plain-text marker byte 0x00`);
  }
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(1));
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Not the parser's message, which would quote the other party's bytes.
    throw new Error(`${what} is not valid JSON`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${what} is not a JSON object`);
  }
  return parsed as Record<string, unknown>;
}

function assertSameBytes(expected: Uint8Array, actual: Uint8Array, what: string): void {
  if (expected.length !== actual.length || expected.some((byte, index) => byte !== actual[index])) {
    throw new Error(`${what} is not in canonical form`);
  }
}

function network(value: unknown, what: string): DirectoryNetwork {
  if (value !== 'testnet' && value !== 'mainnet') throw new Error(`${what} has an unknown network`);
  return value;
}

/** The metadata value of an attestation: `0x00` + canonical JSON with a fixed key order. */
export function encodeAttestation(attestation: Attestation): Uint8Array {
  if (!METHOD_PATTERN.test(attestation.method)) throw new Error('method must be 1-64 printable ASCII characters');
  return encodeJson({
    type: ATTESTATION_TYPE,
    network: attestation.network,
    callsign: canonicalCallsign(attestation.callsign),
    method: attestation.method,
    validUntil: canonicalUtcSeconds(attestation.validUntil, 'validUntil'),
  });
}

/**
 * Strictly decodes an attestation value: the marker byte, valid UTF-8, exactly the fields `type`,
 * `network`, `callsign`, `method`, `validUntil` in their canonical forms, and re-encoding must
 * reproduce the bytes. Throws otherwise.
 */
export function decodeAttestationStrict(bytes: Uint8Array): Attestation {
  const record = parseJsonObject(bytes, 'attestation');
  if (record.type !== ATTESTATION_TYPE) throw new Error('attestation has an unknown type');
  if (
    typeof record.callsign !== 'string' ||
    typeof record.method !== 'string' ||
    typeof record.validUntil !== 'string'
  ) {
    throw new Error('attestation lacks a field');
  }
  const attestation: Attestation = {
    network: network(record.network, 'attestation'),
    callsign: canonicalCallsign(record.callsign),
    method: record.method,
    validUntil: canonicalUtcSeconds(record.validUntil, 'validUntil'),
  };
  assertSameBytes(encodeAttestation(attestation), bytes, 'attestation');
  return attestation;
}

/** The message of a revocation transfer: `0x00` + canonical JSON with a fixed key order. */
export function encodeRevocation(revocation: Revocation): Uint8Array {
  return encodeJson({
    type: REVOCATION_TYPE,
    network: revocation.network,
    callsign: canonicalCallsign(revocation.callsign),
    effectiveFrom: canonicalUtcSeconds(revocation.effectiveFrom, 'effectiveFrom'),
  });
}

/** Strictly decodes a revocation message, like {@link decodeAttestationStrict}. */
export function decodeRevocationStrict(bytes: Uint8Array): Revocation {
  const record = parseJsonObject(bytes, 'revocation');
  if (record.type !== REVOCATION_TYPE) throw new Error('revocation has an unknown type');
  if (typeof record.callsign !== 'string' || typeof record.effectiveFrom !== 'string') {
    throw new Error('revocation lacks a field');
  }
  const revocation: Revocation = {
    network: network(record.network, 'revocation'),
    callsign: canonicalCallsign(record.callsign),
    effectiveFrom: canonicalUtcSeconds(record.effectiveFrom, 'effectiveFrom'),
  };
  assertSameBytes(encodeRevocation(revocation), bytes, 'revocation');
  return revocation;
}

/**
 * Whether a transfer message (hex) claims to be a revocation: it starts like one. An attestor's
 * other transfers to a station (XYM, notes) don't, and must not make the revocation list look
 * incomplete; one that starts like a revocation but doesn't hold up must (security-critic, TODO-023).
 */
export function looksLikeRevocation(messageHex: string): boolean {
  return messageHex.toUpperCase().startsWith('007B2274797065223A2273796D71736C2D7265766F6B652D763122');
}

/**
 * When a revocation takes effect: its `effectiveFrom`, but never more than
 * {@link MAX_REVOCATION_BACKDATE_MS} before it was confirmed (design study §3.4), which limits how
 * much past confirmation a leaked attestor key can undo.
 */
export function revocationEffectiveMs(revocation: Revocation, confirmedAtMs: number): number {
  return Math.max(Date.parse(revocation.effectiveFrom), confirmedAtMs - MAX_REVOCATION_BACKDATE_MS);
}
