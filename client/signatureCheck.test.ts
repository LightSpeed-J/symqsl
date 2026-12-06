// The CLI's signature checks refuse what symbol-sdk's JavaScript Ed25519 verify alone accepts but the
// WebAssembly build and the Symbol node refuse: small-order and mixed-order public keys, and S = 0
// (TODO-080). Without them a hostile server could present a "signature" nobody made.
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PrivateKey, PublicKey, Signature } from 'symbol-sdk';
import { KeyPair, SymbolFacade, Verifier, models as sc } from 'symbol-sdk/symbol';
import { describe, expect, it } from 'vitest';
import {
  addPoints,
  decodePoint,
  encodePoint,
  isUsablePublicKey,
  multiplyPoint,
  verifySignature,
  verifyTransactionSignature,
  type EdwardsPoint,
} from './signatureCheck.js';
import { addressOf } from './attestationVerify.js';

const HASH_MODE = 'Sha2_512';
interface Ed25519Impl {
  verify(hashMode: string, message: Uint8Array, signature: Uint8Array, publicKey: Uint8Array): boolean;
}
const loadImpl = async (file: string): Promise<Ed25519Impl> =>
  (
    (await import(
      pathToFileURL(join(dirname(createRequire(import.meta.url).resolve('symbol-sdk')), 'impl', file)).href
    )) as { default: Ed25519Impl }
  ).default;

const fromHex = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'hex'));
const L = 2n ** 252n + 27742317777372353535851937790883648493n;
const BASE = decodePoint(fromHex('5866666666666666666666666666666666666666666666666666666666666666'))!;
const littleEndian = (value: bigint): Uint8Array => {
  const bytes = new Uint8Array(32);
  for (let i = 0, v = value; i < 32; i++, v >>= 8n) bytes[i] = Number(v & 0xffn);
  return bytes;
};
const isIdentity = (point: EdwardsPoint): boolean => encodePoint(point).every((byte, i) => byte === (i === 0 ? 1 : 0));

// Canonical encodings of all 8 points of small order (orders 1, 2, 4 and 8).
const SMALL_ORDER_KEYS = [
  '0100000000000000000000000000000000000000000000000000000000000000',
  'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  '0000000000000000000000000000000000000000000000000000000000000000',
  '0000000000000000000000000000000000000000000000000000000000000080',
  '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05',
  '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc85',
  'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a',
  'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa',
];

describe('signature checks', () => {
  it('know the base point and the group order', () => {
    expect(isIdentity(multiplyPoint(BASE, L))).toBe(true);
    expect(isIdentity(BASE)).toBe(false);
  });

  it('refuse every small-order public key', () => {
    for (const key of SMALL_ORDER_KEYS) {
      const point = decodePoint(fromHex(key));
      expect(point, key).toBeDefined();
      expect(isIdentity(multiplyPoint(point!, 8n)), key).toBe(true);
      expect(isUsablePublicKey(fromHex(key)), key).toBe(false);
    }
  });

  it('refuse a key with a small-order component and non-canonical or invalid encodings', () => {
    const publicKey = new KeyPair(new PrivateKey(randomBytes(32))).publicKey.bytes;
    expect(isUsablePublicKey(publicKey)).toBe(true);
    const mixed = encodePoint(addPoints(decodePoint(publicKey)!, decodePoint(fromHex(SMALL_ORDER_KEYS[4]))!));
    expect(isUsablePublicKey(mixed)).toBe(false);
    // y = p + 1 encodes the identity non-canonically; y = 2 is not on the curve.
    expect(isUsablePublicKey(fromHex('eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f'))).toBe(false);
    expect(decodePoint(fromHex('0200000000000000000000000000000000000000000000000000000000000000'))).toBeUndefined();
  });

  it('accept the public keys of ordinary accounts and their signatures', () => {
    for (let i = 0; i < 20; i++) {
      const keyPair = new KeyPair(new PrivateKey(randomBytes(32)));
      const message = new Uint8Array(randomBytes(100));
      expect(isUsablePublicKey(keyPair.publicKey.bytes)).toBe(true);
      expect(verifySignature(keyPair.publicKey, message, keyPair.sign(message))).toBe(true);
    }
  });

  it('refuse forgeries the JavaScript verify alone accepts and the WebAssembly build refuses', async () => {
    const js = await loadImpl('ed25519_js.js');
    const wasm = await loadImpl('ed25519_wasm.js');
    const identityKey = fromHex(SMALL_ORDER_KEYS[0]);
    const a = 123456789n;
    const forgeries = [
      // R = identity, S = 0: verifies against the identity key for any message.
      Uint8Array.from([...fromHex(SMALL_ORDER_KEYS[0]), ...new Uint8Array(32)]),
      // R = aB, S = a for any a: [S]B = R + [h]A since A is the identity.
      Uint8Array.from([...encodePoint(multiplyPoint(BASE, a)), ...littleEndian(a)]),
    ];
    for (const forgery of forgeries) {
      const message = new Uint8Array(randomBytes(64));
      expect(js.verify(HASH_MODE, message, forgery, identityKey)).toBe(true);
      expect(new Verifier(new PublicKey(identityKey)).verify(message, new Signature(forgery))).toBe(true);
      expect(wasm.verify(HASH_MODE, message, forgery, identityKey)).toBe(false);
      expect(verifySignature(new PublicKey(identityKey), message, new Signature(forgery))).toBe(false);
    }
  });

  it('refuse a transaction "signed" by a small-order key', () => {
    const facade = new SymbolFacade('testnet');
    const identityKey = new PublicKey(SMALL_ORDER_KEYS[0]);
    const transaction = facade.transactionFactory.create({
      type: 'transfer_transaction_v1',
      signerPublicKey: identityKey,
      deadline: 1n,
      recipientAddress: addressOf(facade, new KeyPair(PrivateKey.random()).publicKey),
    });
    transaction.signature = new sc.Signature(Uint8Array.from([...fromHex(SMALL_ORDER_KEYS[0]), ...new Uint8Array(32)]));
    expect(facade.verifyTransaction(transaction, transaction.signature)).toBe(true);
    expect(verifyTransactionSignature(facade, transaction)).toBe(false);

    const keyPair = new KeyPair(PrivateKey.random());
    const honest = facade.transactionFactory.create({
      type: 'transfer_transaction_v1',
      signerPublicKey: keyPair.publicKey,
      deadline: 1n,
      recipientAddress: addressOf(facade, identityKey),
    });
    honest.signature = new sc.Signature(facade.signTransaction(keyPair, honest).bytes);
    expect(verifyTransactionSignature(facade, honest)).toBe(true);
  });
});
