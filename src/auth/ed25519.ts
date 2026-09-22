import { createPublicKey, verify as cryptoVerify } from 'node:crypto';

// Minimal SPKI DER wrapper for a raw 32-byte Ed25519 public key (OID 1.3.101.112 = "id-Ed25519"),
// letting node:crypto verify a symbol-sdk `KeyPair.sign()` signature without symbol-sdk ever being
// a server dependency (see docs/architecture/architecture.md §3/§4.2 — the server intentionally
// never depends on symbol-sdk, and the prod Docker image's `npm ci --omit=dev` relies on that).
// Verified against a real symbol-sdk-generated keypair/signature during TODO-028 planning.
const SPKI_ED25519_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

const HEX_PUBLIC_KEY_PATTERN = /^[0-9a-fA-F]{64}$/;
const SIGNATURE_LENGTH_BYTES = 64;

/**
 * Verifies an Ed25519 signature against a raw 64-character-hex public key. Never throws — any
 * malformed input (bad hex, wrong-length signature, etc.) simply verifies to `false`.
 */
export function verifyEd25519(publicKeyHex: string, message: Uint8Array, signature: Uint8Array): boolean {
  if (!HEX_PUBLIC_KEY_PATTERN.test(publicKeyHex) || signature.length !== SIGNATURE_LENGTH_BYTES) {
    return false;
  }
  try {
    const der = Buffer.concat([SPKI_ED25519_PREFIX, Buffer.from(publicKeyHex, 'hex')]);
    const keyObject = createPublicKey({ key: der, format: 'der', type: 'spki' });
    return cryptoVerify(null, Buffer.from(message), keyObject, Buffer.from(signature));
  } catch {
    return false;
  }
}
