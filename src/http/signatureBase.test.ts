import { describe, expect, it } from 'vitest';
import { buildSignatureBase, formatSignatureInputValue } from './signatureBase.js';

describe('formatSignatureInputValue', () => {
  it('matches the fixed-subset format documented in external-design.md §1.1', () => {
    const value = formatSignatureInputValue({
      created: 1789306000,
      nonce: 'pXV8b3G2',
      keyid: 'a1b2',
      alg: 'ed25519',
    });

    expect(value).toBe(
      '("@method" "@path" "content-digest");created=1789306000;nonce="pXV8b3G2";keyid="a1b2";alg="ed25519"',
    );
  });
});

describe('buildSignatureBase', () => {
  it('produces the exact multi-line signature base for fixed inputs', () => {
    const base = buildSignatureBase({
      method: 'POST',
      path: '/qsl',
      contentDigest: 'sha-256=:X48E9qOokqqrvdts8nOJRJN3OWDUoyWxBf7kbu9DBPE=:',
      params: { created: 1789306000, nonce: 'pXV8b3G2', keyid: 'a1b2', alg: 'ed25519' },
    });

    expect(base).toBe(
      [
        '"@method": POST',
        '"@path": /qsl',
        '"content-digest": sha-256=:X48E9qOokqqrvdts8nOJRJN3OWDUoyWxBf7kbu9DBPE=:',
        '"@signature-params": ("@method" "@path" "content-digest");created=1789306000;nonce="pXV8b3G2";keyid="a1b2";alg="ed25519"',
      ].join('\n'),
    );
  });

  it('has no trailing newline', () => {
    const base = buildSignatureBase({
      method: 'POST',
      path: '/qsl/abc/approve',
      contentDigest: 'sha-256=:AAAA:',
      params: { created: 1, nonce: 'n', keyid: 'k', alg: 'ed25519' },
    });

    expect(base.endsWith('\n')).toBe(false);
  });
});
