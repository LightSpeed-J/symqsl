import { describe, expect, it } from 'vitest';
import { isWellFormedContentDigest, parseSignatureHeader, parseSignatureInputHeader } from './headerParser.js';

const VALID_KEYID = 'a1b2'.repeat(16); // 64 hex chars

describe('parseSignatureInputHeader', () => {
  it('parses the exact example format from external-design.md §1.1', () => {
    const value = `sig1=("@method" "@authority" "@path" "content-digest");created=1789306000;nonce="pXV8b3G2";keyid="${VALID_KEYID}";alg="ed25519"`;

    expect(parseSignatureInputHeader(value)).toEqual({
      created: 1789306000,
      nonce: 'pXV8b3G2',
      keyid: VALID_KEYID,
      alg: 'ed25519',
    });
  });

  it('lowercases the keyid', () => {
    const value = `sig1=("@method" "@authority" "@path" "content-digest");created=1;nonce="n";keyid="${VALID_KEYID.toUpperCase()}";alg="ed25519"`;
    expect(parseSignatureInputHeader(value)?.keyid).toBe(VALID_KEYID);
  });

  it.each([
    ['undefined header', undefined],
    [
      'reordered components',
      `sig1=("@path" "@method" "content-digest");created=1;nonce="n";keyid="${VALID_KEYID}";alg="ed25519"`,
    ],
    [
      'extra component',
      `sig1=("@method" "@path" "content-digest" "@authority");created=1;nonce="n";keyid="${VALID_KEYID}";alg="ed25519"`,
    ],
    ['missing component', `sig1=("@method" "@path");created=1;nonce="n";keyid="${VALID_KEYID}";alg="ed25519"`],
    [
      'non-numeric created',
      `sig1=("@method" "@authority" "@path" "content-digest");created=abc;nonce="n";keyid="${VALID_KEYID}";alg="ed25519"`,
    ],
    [
      'non-hex keyid',
      `sig1=("@method" "@authority" "@path" "content-digest");created=1;nonce="n";keyid="zz";alg="ed25519"`,
    ],
    [
      'short keyid',
      `sig1=("@method" "@authority" "@path" "content-digest");created=1;nonce="n";keyid="a1b2";alg="ed25519"`,
    ],
    [
      'wrong alg',
      `sig1=("@method" "@authority" "@path" "content-digest");created=1;nonce="n";keyid="${VALID_KEYID}";alg="ed25519-legacy"`,
    ],
    [
      'missing quotes around nonce',
      `sig1=("@method" "@authority" "@path" "content-digest");created=1;nonce=n;keyid="${VALID_KEYID}";alg="ed25519"`,
    ],
    [
      'wrong label',
      `sig2=("@method" "@authority" "@path" "content-digest");created=1;nonce="n";keyid="${VALID_KEYID}";alg="ed25519"`,
    ],
  ])('rejects: %s', (_name, value) => {
    expect(parseSignatureInputHeader(value)).toBeNull();
  });
});

describe('parseSignatureHeader', () => {
  it('parses a well-formed Signature header into raw bytes', () => {
    const base64 = Buffer.from('deadbeef', 'hex').toString('base64');
    expect(parseSignatureHeader(`sig1=:${base64}:`)).toEqual(Buffer.from('deadbeef', 'hex'));
  });

  it.each([
    ['undefined', undefined],
    ['missing colons', 'sig1=YWJj'],
    ['wrong label', 'sig2=:YWJj:'],
  ])('rejects: %s', (_name, value) => {
    expect(parseSignatureHeader(value)).toBeNull();
  });
});

describe('isWellFormedContentDigest', () => {
  it('accepts the documented sha-256 format', () => {
    expect(isWellFormedContentDigest('sha-256=:X48E9qOokqqrvdts8nOJRJN3OWDUoyWxBf7kbu9DBPE=:')).toBe(true);
  });

  it.each([
    ['undefined', undefined],
    ['wrong algorithm label', 'sha-512=:AAAA:'],
    ['missing colons', 'sha-256=AAAA'],
  ])('rejects: %s', (_name, value) => {
    expect(isWellFormedContentDigest(value)).toBe(false);
  });
});
