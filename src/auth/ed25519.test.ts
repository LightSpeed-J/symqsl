import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifyEd25519 } from './ed25519.js';

// Deliberately uses only node:crypto-generated Ed25519 keys, never symbol-sdk, so this test suite
// doesn't reintroduce a symbol-sdk dependency into src/ even at test time (see
// docs/architecture/architecture.md §3/§4.2 — the server never depends on symbol-sdk). Real
// interop with a symbol-sdk `KeyPair.sign()` output was verified by hand during TODO-028 planning
// (raw 32-byte public key / raw 64-byte signature are byte-for-byte compatible with node:crypto's
// raw Ed25519 representation).
function generateKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const rawPublicKey = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32);
  return { publicKeyHex: rawPublicKey.toString('hex'), privateKey };
}

describe('verifyEd25519', () => {
  it('verifies a signature produced over the same message', () => {
    const { publicKeyHex, privateKey } = generateKeyPair();
    const message = Buffer.from('hello symqsl');
    const signature = cryptoSign(null, message, privateKey);

    expect(verifyEd25519(publicKeyHex, message, signature)).toBe(true);
  });

  it('rejects a signature over a different message', () => {
    const { publicKeyHex, privateKey } = generateKeyPair();
    const signature = cryptoSign(null, Buffer.from('original message'), privateKey);

    expect(verifyEd25519(publicKeyHex, Buffer.from('tampered message'), signature)).toBe(false);
  });

  it('rejects a tampered signature byte', () => {
    const { publicKeyHex, privateKey } = generateKeyPair();
    const message = Buffer.from('hello symqsl');
    const signature = cryptoSign(null, message, privateKey);
    signature[0] ^= 0xff;

    expect(verifyEd25519(publicKeyHex, message, signature)).toBe(false);
  });

  it('returns false (never throws) for a malformed public key', () => {
    expect(verifyEd25519('not-hex', Buffer.from('x'), Buffer.alloc(64))).toBe(false);
    expect(verifyEd25519('ab', Buffer.from('x'), Buffer.alloc(64))).toBe(false);
  });

  it('returns false (never throws) for a wrong-length signature', () => {
    const { publicKeyHex } = generateKeyPair();
    expect(verifyEd25519(publicKeyHex, Buffer.from('x'), Buffer.alloc(10))).toBe(false);
  });
});
