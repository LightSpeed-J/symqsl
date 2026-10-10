import { createHash } from 'node:crypto';

// symbol-sdk-free Symbol address handling for the server (see `src/auth/ed25519.ts` for why the
// server avoids that dependency). A Symbol address is 24 bytes: the network byte, then
// RIPEMD-160(SHA3-256(public key)), then the first 3 bytes of SHA3-256 over those 21 bytes as a
// checksum — mirroring symbol-sdk's `Network.publicKeyToAddress`. `address.test.ts` cross-checks
// this against symbol-sdk.
const ADDRESS_SIZE = 24;
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const HEX_ADDRESS_PATTERN = /^[0-9a-fA-F]{48}$/;
const BASE32_ADDRESS_PATTERN = /^[A-Z2-7]{39}$/;

/** The raw 24-byte address (uppercase hex) of `publicKeyHex` on the network `networkByte` identifies. */
export function publicKeyToAddressHex(publicKeyHex: string, networkByte: number): string {
  const publicKeyHash = createHash('sha3-256').update(Buffer.from(publicKeyHex, 'hex')).digest();
  const body = Buffer.concat([Buffer.of(networkByte), createHash('ripemd160').update(publicKeyHash).digest()]);
  const checksum = createHash('sha3-256').update(body).digest().subarray(0, 3);
  return Buffer.concat([body, checksum]).toString('hex').toUpperCase();
}

/**
 * Normalizes an address as the REST gateway may render it — raw hex (48 digits) or the 39-character
 * base32 form, with or without hyphens — to uppercase raw hex; `undefined` if it is neither.
 */
export function normalizeAddressHex(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  if (HEX_ADDRESS_PATTERN.test(value)) return value.toUpperCase();
  const base32 = value.replace(/-/g, '').toUpperCase();
  if (!BASE32_ADDRESS_PATTERN.test(base32)) return undefined;
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const character of base32) {
    buffer = (buffer << 5) | BASE32_ALPHABET.indexOf(character);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return Buffer.from(bytes.slice(0, ADDRESS_SIZE)).toString('hex').toUpperCase();
}
