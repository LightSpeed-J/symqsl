import { describe, expect, it } from 'vitest';
import { buildSignatureBase, formatSignatureInputValue, registrationChallengeMessage } from './signatureBase.js';

describe('formatSignatureInputValue', () => {
  it('matches the fixed-subset format documented in external-design.md §1.1', () => {
    const value = formatSignatureInputValue({
      created: 1789306000,
      nonce: 'pXV8b3G2',
      keyid: 'a1b2',
      alg: 'ed25519',
    });

    expect(value).toBe(
      '("@method" "@authority" "@path" "content-digest");created=1789306000;nonce="pXV8b3G2";keyid="a1b2";alg="ed25519"',
    );
  });
});

describe('buildSignatureBase', () => {
  it('produces the exact multi-line signature base for fixed inputs', () => {
    const base = buildSignatureBase({
      method: 'POST',
      authority: 'Symqsl.Example:443',
      path: '/qsl',
      contentDigest: 'sha-256=:X48E9qOokqqrvdts8nOJRJN3OWDUoyWxBf7kbu9DBPE=:',
      params: { created: 1789306000, nonce: 'pXV8b3G2', keyid: 'a1b2', alg: 'ed25519' },
    });

    expect(base).toBe(
      [
        '"@method": POST',
        '"@authority": symqsl.example',
        '"@path": /qsl',
        '"content-digest": sha-256=:X48E9qOokqqrvdts8nOJRJN3OWDUoyWxBf7kbu9DBPE=:',
        '"@signature-params": ("@method" "@authority" "@path" "content-digest");created=1789306000;nonce="pXV8b3G2";keyid="a1b2";alg="ed25519"',
      ].join('\n'),
    );
  });

  it('has no trailing newline', () => {
    const base = buildSignatureBase({
      method: 'POST',
      authority: 'localhost:3000',
      path: '/qsl/abc/approve',
      contentDigest: 'sha-256=:AAAA:',
      params: { created: 1, nonce: 'n', keyid: 'k', alg: 'ed25519' },
    });

    expect(base.endsWith('\n')).toBe(false);
  });
});

describe('registrationChallengeMessage', () => {
  const challengeId = 'a'.repeat(32);
  const nonce = 'b'.repeat(64);

  it('prefixes the challenge with a fixed domain-separation string', () => {
    expect(registrationChallengeMessage({ challengeId, nonce })).toBe(
      `symqsl-account-registration-v1:${challengeId}:${nonce}`,
    );
  });

  it('is always far longer than a 32-byte transaction hash', () => {
    expect(new TextEncoder().encode(registrationChallengeMessage({ challengeId, nonce })).length).toBeGreaterThan(32);
  });

  it.each([
    ['a 32-character nonce (could be a raw 32-byte hash)', { challengeId, nonce: 'x'.repeat(32) }],
    ['a nonce with non-hex characters', { challengeId, nonce: 'g'.repeat(64) }],
    ['an uppercase nonce', { challengeId, nonce: 'B'.repeat(64) }],
    ['a nonce that is binary text', { challengeId, nonce: '\u0000'.repeat(32) }],
    ['a challengeId with a path separator', { challengeId: `../${'a'.repeat(29)}`, nonce }],
    ['an empty challengeId', { challengeId: '', nonce }],
  ])('refuses %s', (_label, challenge) => {
    expect(() => registrationChallengeMessage(challenge)).toThrow(/registration challenge/);
  });
});
