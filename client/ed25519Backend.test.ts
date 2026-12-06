// The CLI signs with symbol-sdk's JavaScript Ed25519 instead of its WebAssembly build (TODO-080).
// These tests pin that choice and check the JavaScript implementation against an independent one
// (node:crypto, i.e. OpenSSL) and against the WebAssembly build it replaces: keys and signatures must
// be identical, or switching would change what the CLI signs. Verification is not identical for
// edge inputs (small-order public keys, S = 0); signatureCheck.ts adds those refusals.
import { execFile } from 'node:child_process';
import { createPrivateKey, createPublicKey, randomBytes, sign as nodeSign, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const HASH_MODE = 'Sha2_512'; // what symbol-sdk's Symbol KeyPair uses

interface Ed25519Impl {
  keyPairFromSeed(hashMode: string, seed: Uint8Array): { publicKey: Uint8Array };
  sign(hashMode: string, message: Uint8Array, keyPair: unknown): Uint8Array;
  verify(hashMode: string, message: Uint8Array, signature: Uint8Array, publicKey: Uint8Array): boolean;
}

// symbol-sdk's internal implementations, loaded by file URL (they are not in its package exports).
const sdkImpl = (file: string): string =>
  pathToFileURL(join(dirname(createRequire(import.meta.url).resolve('symbol-sdk')), 'impl', file)).href;
const loadImpl = async (file: string): Promise<Ed25519Impl> =>
  ((await import(sdkImpl(file))) as { default: Ed25519Impl }).default;

const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const nodePrivateKey = (seed: Uint8Array): KeyObject =>
  createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]), format: 'der', type: 'pkcs8' });
const nodePublicKey = (seed: Uint8Array): Buffer =>
  createPublicKey(nodePrivateKey(seed)).export({ format: 'der', type: 'spki' }).subarray(12);
const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');
const fromHex = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'hex'));

// RFC 8032 §7.1, tests 1-3 (Ed25519 with SHA-512, which Symbol uses).
const RFC8032 = [
  {
    secret: '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60',
    publicKey: 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a',
    message: '',
    signature:
      'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b',
  },
  {
    secret: '4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb',
    publicKey: '3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c',
    message: '72',
    signature:
      '92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00',
  },
  {
    secret: 'c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7',
    publicKey: 'fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025',
    message: 'af82',
    signature:
      '6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a',
  },
];

describe('symbol-sdk JavaScript Ed25519 (used by the CLI)', () => {
  it('matches the RFC 8032 test vectors', async () => {
    const js = await loadImpl('ed25519_js.js');
    for (const vector of RFC8032) {
      const keyPair = js.keyPairFromSeed(HASH_MODE, fromHex(vector.secret));
      expect(hex(keyPair.publicKey)).toBe(vector.publicKey);
      const signature = js.sign(HASH_MODE, fromHex(vector.message), keyPair);
      expect(hex(signature)).toBe(vector.signature);
      expect(js.verify(HASH_MODE, fromHex(vector.message), signature, keyPair.publicKey)).toBe(true);
    }
  });

  it('derives the same keys and signatures as node:crypto and the WebAssembly build', async () => {
    const js = await loadImpl('ed25519_js.js');
    const wasm = await loadImpl('ed25519_wasm.js');
    // Message lengths around SHA-512 block edges and typical transaction sizes.
    const lengths = [0, 1, 32, 63, 64, 111, 112, 127, 128, 200, 280, 1000];
    for (let i = 0; i < 240; i++) {
      const seed = new Uint8Array(randomBytes(32));
      const message = new Uint8Array(randomBytes(lengths[i % lengths.length]));
      const jsKeyPair = js.keyPairFromSeed(HASH_MODE, seed);
      const wasmKeyPair = wasm.keyPairFromSeed(HASH_MODE, seed);
      const expectedPublicKey = hex(nodePublicKey(seed));
      expect(hex(jsKeyPair.publicKey)).toBe(expectedPublicKey);
      expect(hex(wasmKeyPair.publicKey)).toBe(expectedPublicKey);
      const expectedSignature = hex(nodeSign(null, message, nodePrivateKey(seed)));
      expect(hex(js.sign(HASH_MODE, message, jsKeyPair))).toBe(expectedSignature);
      expect(hex(wasm.sign(HASH_MODE, message, wasmKeyPair))).toBe(expectedSignature);
      expect(js.verify(HASH_MODE, message, fromHex(expectedSignature), jsKeyPair.publicKey)).toBe(true);
      expect(wasm.verify(HASH_MODE, message, fromHex(expectedSignature), wasmKeyPair.publicKey)).toBe(true);
    }
    // About 6 ms per case with the JavaScript implementation: allow for slow CI runners.
  }, 60_000);

  it('rejects a changed message and a non-canonical S, like the WebAssembly build', async () => {
    const js = await loadImpl('ed25519_js.js');
    const wasm = await loadImpl('ed25519_wasm.js');
    const seed = new Uint8Array(randomBytes(32));
    const message = new Uint8Array(randomBytes(100));
    const keyPair = js.keyPairFromSeed(HASH_MODE, seed);
    const signature = js.sign(HASH_MODE, message, keyPair);

    const otherMessage = Uint8Array.from(message, (byte, index) => (index === 0 ? byte ^ 1 : byte));
    expect(js.verify(HASH_MODE, otherMessage, signature, keyPair.publicKey)).toBe(false);
    expect(wasm.verify(HASH_MODE, otherMessage, signature, keyPair.publicKey)).toBe(false);

    // S + L (the group order) verifies mathematically but is not the canonical encoding.
    const L = 2n ** 252n + 27742317777372353535851937790883648493n;
    let s = 0n;
    for (let i = 31; i >= 0; i--) s = (s << 8n) | BigInt(signature[32 + i]);
    let sPlusL = s + L;
    const malleated = signature.slice();
    for (let i = 0; i < 32; i++) {
      malleated[32 + i] = Number(sPlusL & 0xffn);
      sPlusL >>= 8n;
    }
    expect(js.verify(HASH_MODE, message, malleated, keyPair.publicKey)).toBe(false);
    expect(wasm.verify(HASH_MODE, message, malleated, keyPair.publicKey)).toBe(false);
  });
});

// Which implementation symbol-sdk picks, in a fresh process (it decides once, on first use).
const backendInFreshProcess = async (firstImport?: string): Promise<string> => {
  const script = [
    firstImport === undefined
      ? ''
      : `await import(${JSON.stringify(pathToFileURL(join(REPO_ROOT, 'client', firstImport)).href)});`,
    "const { PrivateKey } = await import('symbol-sdk');",
    "const { KeyPair } = await import('symbol-sdk/symbol');",
    "new KeyPair(new PrivateKey('11'.repeat(32)));",
    `const chosen = (await import(${JSON.stringify(sdkImpl('ed25519.js'))})).default.get();`,
    `const js = (await import(${JSON.stringify(sdkImpl('ed25519_js.js'))})).default;`,
    "process.stdout.write(chosen === js ? 'js' : 'wasm');",
  ].join('\n');
  const environment = { ...process.env };
  delete environment.SYMBOL_SDK_NO_WASM;
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '--eval', script],
    { cwd: REPO_ROOT, env: environment },
  );
  return stdout;
};

describe('the CLI Ed25519 backend', () => {
  it('makes symbol-sdk use the JavaScript implementation', async () => {
    expect(await backendInFreshProcess('ed25519Backend.ts')).toBe('js');
  });

  it('is also loaded by facade.ts and signatureCheck.ts, so other entry points get it too', async () => {
    expect(await backendInFreshProcess('facade.ts')).toBe('js');
    expect(await backendInFreshProcess('signatureCheck.ts')).toBe('js');
  });

  it('is needed: without it symbol-sdk uses the WebAssembly build', async () => {
    expect(await backendInFreshProcess()).toBe('wasm');
  });

  it('is the first module the CLI imports', () => {
    const firstImport = /^import\s.*$/m.exec(readFileSync(join(REPO_ROOT, 'client', 'cli.ts'), 'utf8'));
    expect(firstImport?.[0]).toBe("import './ed25519Backend.js';");
  });
});
