import { describe, expect, it } from 'vitest';
import { metadataGenerateKey } from 'symbol-sdk/symbol';
import {
  baseCallsign,
  callsignClaimKey,
  canonicalCallsign,
  decodeCallsignClaimStrict,
  encodeCallsignClaim,
  metadataKey,
  metadataKeyHex,
} from './callsign.js';

describe('canonicalCallsign', () => {
  it('trims and uppercases ASCII callsigns', () => {
    expect(canonicalCallsign(' ja1abc ')).toBe('JA1ABC');
    expect(canonicalCallsign('4X1A')).toBe('4X1A');
  });

  it('refuses designators, look-alikes and malformed values', () => {
    for (const input of [
      'JA1ABC/P',
      'ＪＡ1ABC',
      'JА1ABC' /* Cyrillic А */,
      'ABC',
      '123',
      'J1',
      'A'.repeat(15) + '12',
      '',
    ]) {
      expect(() => canonicalCallsign(input)).toThrow();
    }
  });
});

describe('baseCallsign (decision D3 test vectors)', () => {
  it.each([
    ['JA1ABC', 'JA1ABC'],
    ['ja1abc/p', 'JA1ABC'],
    ['JA1ABC/1', 'JA1ABC'],
    ['JA1ABC/QRP', 'JA1ABC'],
    ['JA1ABC/MM', 'JA1ABC'],
    ['DL/JA1ABC', 'JA1ABC'],
    ['DL/JA1ABC/P', 'JA1ABC'],
    ['KH6/W1AW', 'W1AW'],
    ['W1AW/KH6', 'W1AW'],
    ['VP2V/W1XYZ', 'W1XYZ'],
    ['W1XYZ/VP2V', 'W1XYZ'],
  ])('%s -> %s', (input, expected) => {
    expect(baseCallsign(input)).toBe(expected);
  });

  it.each([
    ['9A1A/K1AB', 'two complete callsigns of equal length'],
    ['DL/P', 'no complete callsign'],
    ['A/B/C/D1E', 'more than three parts'],
    ['JA1ABC//P', 'an empty part'],
    ['JA1ABC/Ｐ', 'a non-ASCII part'],
    ['AB', 'too short'],
  ])('%s -> undefined (%s)', (input) => {
    expect(baseCallsign(input)).toBeUndefined();
  });
});

describe('metadataKey', () => {
  it("matches symbol-sdk's metadataGenerateKey", () => {
    for (const seed of ['symqsl/callsign/v1:JA1ABC', 'symqsl/callsign/v1:W1AW', '', 'ä']) {
      expect(metadataKey(seed)).toBe(metadataGenerateKey(seed));
    }
  });

  it('reproduces the worked example of design study §3.3', () => {
    expect(metadataKeyHex(callsignClaimKey('JA1ABC'))).toBe('803DE5775991287D');
    expect(metadataKeyHex(callsignClaimKey('ja1abc'))).toBe('803DE5775991287D');
  });
});

describe('callsign claim values', () => {
  const encodeJson = (json: string) => new Uint8Array([0, ...new TextEncoder().encode(json)]);

  it('round-trips the canonical encoding', () => {
    const bytes = encodeCallsignClaim({ network: 'testnet', callsign: 'ja1abc' });
    expect(new TextDecoder().decode(bytes.subarray(1))).toBe(
      '{"type":"symqsl-callsign-v1","network":"testnet","callsign":"JA1ABC"}',
    );
    expect(decodeCallsignClaimStrict(bytes)).toEqual({ network: 'testnet', callsign: 'JA1ABC' });
  });

  it.each([
    ['a lowercase callsign', '{"type":"symqsl-callsign-v1","network":"testnet","callsign":"ja1abc"}'],
    ['another key order', '{"network":"testnet","type":"symqsl-callsign-v1","callsign":"JA1ABC"}'],
    ['an extra field', '{"type":"symqsl-callsign-v1","network":"testnet","callsign":"JA1ABC","x":1}'],
    ['whitespace', '{"type": "symqsl-callsign-v1","network":"testnet","callsign":"JA1ABC"}'],
    ['an unknown type', '{"type":"symqsl-callsign-v2","network":"testnet","callsign":"JA1ABC"}'],
    ['an unknown network', '{"type":"symqsl-callsign-v1","network":"devnet","callsign":"JA1ABC"}'],
    ['a designator', '{"type":"symqsl-callsign-v1","network":"testnet","callsign":"JA1ABC/P"}'],
    ['an array', '[]'],
  ])('refuses %s', (_label, json) => {
    expect(() => decodeCallsignClaimStrict(encodeJson(json))).toThrow();
  });

  it('refuses a missing marker byte and invalid UTF-8', () => {
    expect(() => decodeCallsignClaimStrict(new TextEncoder().encode('{}'))).toThrow('marker');
    expect(() => decodeCallsignClaimStrict(new Uint8Array([0, 0xff]))).toThrow();
  });
});
