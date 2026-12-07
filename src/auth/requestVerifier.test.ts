import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { computeContentDigestHeader } from '../http/contentDigest.js';
import { buildSignatureBase, formatSignatureInputValue } from '../http/signatureBase.js';
import { NonceCache } from './nonceCache.js';
import type { RawSignatureHeaders } from './requestVerifier.js';
import { verifyRequestSignature } from './requestVerifier.js';

function generateKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const keyid = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');
  return { keyid, privateKey };
}

interface Fixture {
  method: string;
  authority: string;
  path: string;
  rawBody: Buffer;
  headers: RawSignatureHeaders;
}

function buildValidRequest(overrides: Partial<{ created: number; nonce: string }> = {}): Fixture {
  const { keyid, privateKey } = generateKeyPair();
  const method = 'POST';
  const path = '/qsl';
  const rawBody = Buffer.from('{"a":1}');
  const contentDigest = computeContentDigestHeader(rawBody);
  const params = {
    created: overrides.created ?? Math.floor(Date.now() / 1000),
    nonce: overrides.nonce ?? 'nonceValue123',
    keyid,
    alg: 'ed25519' as const,
  };
  const authority = 'symqsl.test';
  const base = buildSignatureBase({ method, authority, path, contentDigest, params });
  const signature = cryptoSign(null, Buffer.from(base), privateKey);

  return {
    method,
    authority,
    path,
    rawBody,
    headers: {
      contentDigest,
      signatureInput: `sig1=${formatSignatureInputValue(params)}`,
      signature: `sig1=:${signature.toString('base64')}:`,
    },
  };
}

describe('verifyRequestSignature', () => {
  it('accepts a fully valid request', () => {
    const req = buildValidRequest();
    const result = verifyRequestSignature({ ...req, nonceCache: new NonceCache(60_000), replayWindowSeconds: 60 });
    expect(result.status).toBe('valid');
  });

  it('reports "missing" when none of the three headers are present', () => {
    const result = verifyRequestSignature({
      method: 'POST',
      path: '/qsl',
      headers: { contentDigest: undefined, signatureInput: undefined, signature: undefined },
      rawBody: Buffer.alloc(0),
      nonceCache: new NonceCache(60_000),
      replayWindowSeconds: 60,
    });
    expect(result.status).toBe('missing');
  });

  it('rejects a `created` timestamp outside the replay window', () => {
    const req = buildValidRequest({ created: Math.floor(Date.now() / 1000) - 3600 });
    const result = verifyRequestSignature({ ...req, nonceCache: new NonceCache(60_000), replayWindowSeconds: 60 });
    expect(result.status).toBe('invalid');
  });

  it('reports "busy" when the replay cache is full, before verifying or recording anything', () => {
    const nonceCache = new NonceCache(60_000, { maxEntries: 1 });
    nonceCache.record('someone', 'earlier', 'other-source');
    const req = buildValidRequest({ nonce: 'freshNonce' });
    expect(verifyRequestSignature({ ...req, nonceCache, replayWindowSeconds: 60 }).status).toBe('busy');
    expect(nonceCache.size).toBe(1);
    expect(nonceCache.has('someone', 'earlier')).toBe(true); // nothing evicted to make room
  });

  it('still reports a replay as "invalid" when the cache is full (the peek comes first)', () => {
    const req = buildValidRequest({ nonce: 'replayedNonce' });
    const nonceCache = new NonceCache(60_000, { maxEntries: 1 });
    expect(verifyRequestSignature({ ...req, nonceCache, replayWindowSeconds: 60 }).status).toBe('valid');
    expect(verifyRequestSignature({ ...req, nonceCache, replayWindowSeconds: 60 }).status).toBe('invalid');
  });

  it('reports "source-busy" once the source holds its share, while other sources go on', () => {
    const nonceCache = new NonceCache(60_000, { maxEntries: 100, maxEntriesPerSource: 1 });
    const first = verifyRequestSignature({
      ...buildValidRequest({ nonce: 'first' }),
      nonceCache,
      source: '2001:db8:1::/48',
      replayWindowSeconds: 60,
    });
    expect(first.status).toBe('valid');
    const second = verifyRequestSignature({
      ...buildValidRequest({ nonce: 'second' }),
      nonceCache,
      source: '2001:db8:1::/48',
      replayWindowSeconds: 60,
    });
    expect(second.status).toBe('source-busy');
    const elsewhere = verifyRequestSignature({
      ...buildValidRequest({ nonce: 'third' }),
      nonceCache,
      source: '198.51.100.7',
      replayWindowSeconds: 60,
    });
    expect(elsewhere.status).toBe('valid');
    expect(nonceCache.size).toBe(2);
  });

  it('rejects a replayed (keyid, nonce) pair', () => {
    const req = buildValidRequest({ nonce: 'reusedNonceValue' });
    const nonceCache = new NonceCache(60_000);
    expect(verifyRequestSignature({ ...req, nonceCache, replayWindowSeconds: 60 }).status).toBe('valid');
    expect(verifyRequestSignature({ ...req, nonceCache, replayWindowSeconds: 60 }).status).toBe('invalid');
  });

  it('rejects when Content-Digest does not match the actual body', () => {
    const req = buildValidRequest();
    const tampered = { ...req, rawBody: Buffer.from('{"a":2}') };
    const result = verifyRequestSignature({ ...tampered, nonceCache: new NonceCache(60_000), replayWindowSeconds: 60 });
    expect(result.status).toBe('invalid');
  });

  it('rejects a tampered signature', () => {
    const req = buildValidRequest();
    const match = /^sig1=:(.+):$/.exec(req.headers.signature!)!;
    const signatureBytes = Buffer.from(match[1], 'base64');
    signatureBytes[0] ^= 0xff;
    const badSignature = `sig1=:${signatureBytes.toString('base64')}:`;
    const tampered = { ...req, headers: { ...req.headers, signature: badSignature } };
    const result = verifyRequestSignature({ ...tampered, nonceCache: new NonceCache(60_000), replayWindowSeconds: 60 });
    expect(result.status).toBe('invalid');
  });

  it('does not consume the nonce when the signature is invalid, so a genuine request with the same nonce can still succeed afterwards', () => {
    // Regression test for a Medium security finding (security-critic, TODO-028 round 1): an earlier
    // version recorded the nonce as used *before* verifying the signature, letting an attacker who
    // merely observed a victim's (keyid, nonce) pair in flight burn it with a forged signature,
    // forcing the victim's genuine request to fail as a spurious replay.
    const req = buildValidRequest({ nonce: 'sharedNonceValue' });
    const nonceCache = new NonceCache(60_000);

    const match = /^sig1=:(.+):$/.exec(req.headers.signature!)!;
    const signatureBytes = Buffer.from(match[1], 'base64');
    signatureBytes[0] ^= 0xff;
    const forged = { ...req, headers: { ...req.headers, signature: `sig1=:${signatureBytes.toString('base64')}:` } };
    expect(verifyRequestSignature({ ...forged, nonceCache, replayWindowSeconds: 60 }).status).toBe('invalid');

    // The genuine request, with the same nonce, still succeeds — the forged attempt above never
    // actually consumed it.
    expect(verifyRequestSignature({ ...req, nonceCache, replayWindowSeconds: 60 }).status).toBe('valid');
  });

  it('rejects when the signed path does not match the request path (cross-endpoint replay)', () => {
    const req = buildValidRequest();
    const result = verifyRequestSignature({
      ...req,
      path: '/qsl/abc/approve',
      nonceCache: new NonceCache(60_000),
      replayWindowSeconds: 60,
    });
    expect(result.status).toBe('invalid');
  });

  it('rejects a malformed Signature-Input header', () => {
    const req = buildValidRequest();
    const malformed = { ...req, headers: { ...req.headers, signatureInput: 'garbage' } };
    const result = verifyRequestSignature({
      ...malformed,
      nonceCache: new NonceCache(60_000),
      replayWindowSeconds: 60,
    });
    expect(result.status).toBe('invalid');
  });
});

describe('verifyRequestSignature @authority (TODO-029)', () => {
  it('rejects a request signed for another server, or with no authority to compare', () => {
    const req = buildValidRequest();
    expect(
      verifyRequestSignature({
        ...req,
        authority: 'other.example',
        nonceCache: new NonceCache(60_000),
        replayWindowSeconds: 60,
      }).status,
    ).toBe('invalid');
    expect(
      verifyRequestSignature({
        ...req,
        authority: undefined,
        nonceCache: new NonceCache(60_000),
        replayWindowSeconds: 60,
      }).status,
    ).toBe('invalid');
  });

  it('accepts the same authority with a different case or a default port', () => {
    const req = buildValidRequest();
    expect(
      verifyRequestSignature({
        ...req,
        authority: 'SYMQSL.test:443',
        nonceCache: new NonceCache(60_000),
        replayWindowSeconds: 60,
      }).status,
    ).toBe('valid');
  });
});
