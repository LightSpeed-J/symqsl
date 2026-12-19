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
    expect(canonicalCallsign(' qa1abc ')).toBe('QA1ABC');
    expect(canonicalCallsign('4X1A')).toBe('4X1A');
  });

  it('refuses designators, look-alikes and malformed values', () => {
    for (const input of [
      'QA1ABC/P',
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
    ['QA1ABC', 'QA1ABC'],
    ['qa1abc/p', 'QA1ABC'],
    ['QA1ABC/1', 'QA1ABC'],
    ['QA1ABC/QRP', 'QA1ABC'],
    ['QA1ABC/MM', 'QA1ABC'],
    ['DL/QA1ABC', 'QA1ABC'],
    ['DL/QA1ABC/P', 'QA1ABC'],
    ['KH6/Q1AW', 'Q1AW'],
    ['Q1AW/KH6', 'Q1AW'],
    ['VP2V/Q1XYZ', 'Q1XYZ'],
    ['Q1XYZ/VP2V', 'Q1XYZ'],
  ])('%s -> %s', (input, expected) => {
    expect(baseCallsign(input)).toBe(expected);
  });

  it.each([
    ['9A1A/K1AB', 'two complete callsigns of equal length'],
    ['DL/P', 'no complete callsign'],
    ['A/B/C/D1E', 'more than three parts'],
    ['QA1ABC//P', 'an empty part'],
    ['QA1ABC/Ｐ', 'a non-ASCII part'],
    ['AB', 'too short'],
  ])('%s -> undefined (%s)', (input) => {
    expect(baseCallsign(input)).toBeUndefined();
  });
});

describe('metadataKey', () => {
  it("matches symbol-sdk's metadataGenerateKey", () => {
    for (const seed of ['symqsl/callsign/v1:QA1ABC', 'symqsl/callsign/v1:Q1AW', '', 'ä']) {
      expect(metadataKey(seed)).toBe(metadataGenerateKey(seed));
    }
  });

  it('reproduces the worked example of design study §3.3', () => {
    expect(metadataKeyHex(callsignClaimKey('QA1ABC'))).toBe('8B4AA49E2E10D834');
    expect(metadataKeyHex(callsignClaimKey('qa1abc'))).toBe('8B4AA49E2E10D834');
  });
});

describe('callsign claim values', () => {
  const encodeJson = (json: string) => new Uint8Array([0, ...new TextEncoder().encode(json)]);

  it('round-trips the canonical encoding', () => {
    const bytes = encodeCallsignClaim({ network: 'testnet', callsign: 'qa1abc' });
    expect(new TextDecoder().decode(bytes.subarray(1))).toBe(
      '{"type":"symqsl-callsign-v1","network":"testnet","callsign":"QA1ABC"}',
    );
    expect(decodeCallsignClaimStrict(bytes)).toEqual({ network: 'testnet', callsign: 'QA1ABC' });
  });

  it.each([
    ['a lowercase callsign', '{"type":"symqsl-callsign-v1","network":"testnet","callsign":"qa1abc"}'],
    ['another key order', '{"network":"testnet","type":"symqsl-callsign-v1","callsign":"QA1ABC"}'],
    ['an extra field', '{"type":"symqsl-callsign-v1","network":"testnet","callsign":"QA1ABC","x":1}'],
    ['whitespace', '{"type": "symqsl-callsign-v1","network":"testnet","callsign":"QA1ABC"}'],
    ['an unknown type', '{"type":"symqsl-callsign-v2","network":"testnet","callsign":"QA1ABC"}'],
    ['an unknown network', '{"type":"symqsl-callsign-v1","network":"devnet","callsign":"QA1ABC"}'],
    ['a designator', '{"type":"symqsl-callsign-v1","network":"testnet","callsign":"QA1ABC/P"}'],
    ['an array', '[]'],
  ])('refuses %s', (_label, json) => {
    expect(() => decodeCallsignClaimStrict(encodeJson(json))).toThrow();
  });

  it('refuses a missing marker byte and invalid UTF-8', () => {
    expect(() => decodeCallsignClaimStrict(new TextEncoder().encode('{}'))).toThrow('marker');
    expect(() => decodeCallsignClaimStrict(new Uint8Array([0, 0xff]))).toThrow();
  });
});
