import { createHash } from 'node:crypto';

// Callsign handling for the callsign -> public key directory (TODO-049 / TODO-023, design study
// docs/architecture/design-study-log-matching-and-directory.md §3). Pure and symbol-sdk-free: it is
// shared by the CLI (client/) and the server, so both compute the same canonical form, base
// callsign and metadata key — a mismatch would make lookups silently find nothing.

/** A canonical callsign: ASCII uppercase letters and digits only, with both, 3-16 characters. */
export const CANONICAL_CALLSIGN_PATTERN = /^(?=[A-Z0-9]*[A-Z])(?=[A-Z0-9]*[0-9])[A-Z0-9]{3,16}$/;
const ASCII_ALPHANUMERIC = /^[A-Za-z0-9]+$/;
// A complete callsign (as opposed to a prefix such as "DL"/"KH6" or a suffix such as "P"/"QRP"/"1"):
// it contains a digit followed later by at least one letter it ends with.
const COMPLETE_CALLSIGN = /^[A-Z0-9]*[0-9][A-Z]+$/;
const MAX_CALLSIGN_PARTS = 3;

/**
 * The canonical form of a callsign without portable designators: trimmed, ASCII letters
 * uppercased. Throws for anything else — in particular non-ASCII look-alikes (fullwidth, Cyrillic)
 * are refused rather than case-mapped. Callsigns with `/` must go through {@link baseCallsign}.
 */
export function canonicalCallsign(input: string): string {
  const trimmed = input.trim();
  if (!ASCII_ALPHANUMERIC.test(trimmed)) {
    throw new Error('a callsign must consist of ASCII letters and digits only (no "/" designators here)');
  }
  const upper = trimmed.toUpperCase();
  if (!CANONICAL_CALLSIGN_PATTERN.test(upper)) {
    throw new Error('a callsign must be 3-16 characters and contain both letters and digits');
  }
  return upper;
}

/**
 * The base callsign the directory and log matching use for a callsign as logged, which may carry
 * portable designators (decision D3, 2026-11-14): `JA1ABC/P` -> `JA1ABC`, `DL/JA1ABC` -> `JA1ABC`,
 * `KH6/W1AW` -> `W1AW`, `VP2V/W1XYZ` -> `W1XYZ`. Rule: split on `/` (at most 3 parts, each ASCII
 * alphanumeric); keep the parts that are complete callsigns (a digit, then letters to the end) and
 * canonical; if exactly one remains it is the base, if several, the strictly longest is. Returns
 * `undefined` when no single base can be determined (e.g. two equally long candidates), in which
 * case nothing may be matched or resolved automatically.
 */
export function baseCallsign(input: string): string | undefined {
  const parts = input.trim().split('/');
  if (parts.length > MAX_CALLSIGN_PARTS || !parts.every((part) => ASCII_ALPHANUMERIC.test(part))) return undefined;
  if (parts.length === 1) {
    const upper = parts[0].toUpperCase();
    return CANONICAL_CALLSIGN_PATTERN.test(upper) ? upper : undefined;
  }
  const candidates = parts
    .map((part) => part.toUpperCase())
    .filter((part) => COMPLETE_CALLSIGN.test(part) && CANONICAL_CALLSIGN_PATTERN.test(part));
  if (candidates.length === 0) return undefined;
  const longest = Math.max(...candidates.map((candidate) => candidate.length));
  const best = candidates.filter((candidate) => candidate.length === longest);
  return best.length === 1 ? best[0] : undefined;
}

/**
 * symbol-sdk v3's `metadataGenerateKey(seed)`, reimplemented without the SDK (the server stays
 * symbol-sdk-free; `callsign.test.ts` cross-checks it): SHA3-256 of the UTF-8 seed, first 8 bytes
 * with the top bit of the last one set, read as a little-endian 64-bit integer.
 */
export function metadataKey(seed: string): bigint {
  const keyBytes = createHash('sha3-256').update(seed, 'utf8').digest().subarray(0, 8);
  keyBytes[7] |= 0x80;
  return keyBytes.readBigUInt64LE(0);
}

/** A metadata key as the REST gateway's `scopedMetadataKey` query parameter: 16 uppercase hex digits. */
export function metadataKeyHex(key: bigint): string {
  return key.toString(16).toUpperCase().padStart(16, '0');
}

/** The self-claim metadata key for a canonical callsign (design study §3.3). */
export function callsignClaimKey(callsign: string): bigint {
  return metadataKey(`symqsl/callsign/v1:${canonicalCallsign(callsign)}`);
}

export type DirectoryNetwork = 'testnet' | 'mainnet';

export interface CallsignClaim {
  network: DirectoryNetwork;
  callsign: string;
}

const PLAIN_MESSAGE_MARKER = 0;
const CLAIM_TYPE = 'symqsl-callsign-v1';

/** The metadata value of a self-claim: `0x00` + canonical JSON with a fixed key order. */
export function encodeCallsignClaim(claim: CallsignClaim): Uint8Array {
  const json = JSON.stringify({
    type: CLAIM_TYPE,
    network: claim.network,
    callsign: canonicalCallsign(claim.callsign),
  });
  return new Uint8Array([PLAIN_MESSAGE_MARKER, ...new TextEncoder().encode(json)]);
}

/**
 * Strictly decodes a self-claim value: the marker byte, valid UTF-8, exactly the fields `type`,
 * `network`, `callsign` with a known type and network and a canonical callsign, and re-encoding must
 * reproduce the bytes (so duplicate keys, other key orders or whitespace are refused). Throws
 * otherwise.
 */
export function decodeCallsignClaimStrict(bytes: Uint8Array): CallsignClaim {
  if (bytes.length === 0 || bytes[0] !== PLAIN_MESSAGE_MARKER) {
    throw new Error('callsign claim must start with the plain-text marker byte 0x00');
  }
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(1));
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Not the parser's message, which would quote the claimant's bytes.
    throw new Error('callsign claim is not valid JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('callsign claim is not a JSON object');
  }
  const record = parsed as Record<string, unknown>;
  if (record.type !== CLAIM_TYPE) throw new Error('callsign claim has an unknown type');
  if (record.network !== 'testnet' && record.network !== 'mainnet') {
    throw new Error('callsign claim has an unknown network');
  }
  if (typeof record.callsign !== 'string') throw new Error('callsign claim has no callsign');
  const claim: CallsignClaim = { network: record.network, callsign: canonicalCallsign(record.callsign) };
  const reencoded = encodeCallsignClaim(claim);
  if (reencoded.length !== bytes.length || reencoded.some((byte, index) => byte !== bytes[index])) {
    throw new Error('callsign claim is not in canonical form');
  }
  return claim;
}
