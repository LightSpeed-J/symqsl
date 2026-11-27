import { describe, expect, it } from 'vitest';
import { NonceCache } from '../src/auth/nonceCache.js';
import { verifyRequestSignature } from '../src/auth/requestVerifier.js';
import { accountFromPrivateKey } from './transactionBuilder.js';
import { getFacade } from './facade.js';
import { buildSignedHeaders } from './httpSignature.js';

const SENDER_PRIVATE_KEY = '1'.repeat(64);

describe('buildSignedHeaders', () => {
  it('produces headers in the documented fixed format', () => {
    const account = accountFromPrivateKey(getFacade(), SENDER_PRIVATE_KEY);
    const headers = buildSignedHeaders({
      method: 'POST',
      authority: 'localhost:3000',
      path: '/qsl',
      body: '{}',
      keyPair: account.keyPair,
    });

    expect(headers['Content-Digest']).toMatch(/^sha-256=:[A-Za-z0-9+/]+=*:$/);
    expect(headers['Signature-Input']).toMatch(
      /^sig1=\("@method" "@authority" "@path" "content-digest"\);created=\d+;nonce="[A-Za-z0-9+/=]+";keyid="[0-9a-f]{64}";alg="ed25519"$/,
    );
    expect(headers.Signature).toMatch(/^sig1=:[A-Za-z0-9+/]+=*:$/);
  });

  it('uses the keyPair public key (lowercased) as keyid', () => {
    const account = accountFromPrivateKey(getFacade(), SENDER_PRIVATE_KEY);
    const headers = buildSignedHeaders({
      method: 'POST',
      authority: 'localhost:3000',
      path: '/qsl',
      body: '{}',
      keyPair: account.keyPair,
    });

    expect(headers['Signature-Input']).toContain(`keyid="${account.keyPair.publicKey.toString().toLowerCase()}"`);
  });

  it('never reuses the nonce or the signature across two calls with the same inputs', () => {
    const account = accountFromPrivateKey(getFacade(), SENDER_PRIVATE_KEY);
    const first = buildSignedHeaders({
      method: 'POST',
      authority: 'localhost:3000',
      path: '/qsl',
      body: '{}',
      keyPair: account.keyPair,
    });
    const second = buildSignedHeaders({
      method: 'POST',
      authority: 'localhost:3000',
      path: '/qsl',
      body: '{}',
      keyPair: account.keyPair,
    });

    const nonceOf = (input: string) => /;nonce="([^"]+)"/.exec(input)?.[1];
    expect(nonceOf(first['Signature-Input'])).toBeDefined();
    expect(nonceOf(first['Signature-Input'])).not.toBe(nonceOf(second['Signature-Input']));
    expect(first.Signature).not.toBe(second.Signature);
  });

  it('produces a signature the real server-side verifier accepts (client/server interop)', () => {
    const account = accountFromPrivateKey(getFacade(), SENDER_PRIVATE_KEY);
    const body = '{"hello":"world"}';
    const headers = buildSignedHeaders({
      method: 'POST',
      authority: 'localhost:3000',
      path: '/qsl',
      body,
      keyPair: account.keyPair,
    });

    const result = verifyRequestSignature({
      authority: 'localhost:3000',
      method: 'POST',
      path: '/qsl',
      headers: {
        contentDigest: headers['Content-Digest'],
        signatureInput: headers['Signature-Input'],
        signature: headers.Signature,
      },
      rawBody: Buffer.from(body),
      nonceCache: new NonceCache(60_000),
      replayWindowSeconds: 60,
    });

    expect(result).toEqual({ status: 'valid', keyid: account.keyPair.publicKey.toString().toLowerCase() });
  });
});
