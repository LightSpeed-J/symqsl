import { describe, expect, it } from 'vitest';
import { requestBody, requireCosignature, requireHexKey, requirePayloadObject, ValidationError } from './validation.js';

const VALID_COSIGNATURE = {
  version: '0',
  signerPublicKey: 'a'.repeat(64),
  signature: 'b'.repeat(128),
  parentHash: 'c'.repeat(64),
};

describe('requireHexKey', () => {
  it('accepts a 64-character hex string', () => {
    const key = 'a'.repeat(64);
    expect(requireHexKey(key, 'key')).toBe(key);
  });

  it.each([
    ['too short', 'a'.repeat(63)],
    ['too long', 'a'.repeat(65)],
    ['non-hex characters', 'z'.repeat(64)],
    ['not a string', 123],
    ['missing', undefined],
  ])('rejects %s', (_label, value) => {
    expect(() => requireHexKey(value, 'key')).toThrow(ValidationError);
  });
});

describe('requirePayloadObject', () => {
  it('accepts an object with a string payload field, returning it re-serialized as JSON', () => {
    expect(requirePayloadObject({ payload: 'ABCD' }, 'signedFoo')).toBe(JSON.stringify({ payload: 'ABCD' }));
  });

  it('keeps only the payload field, so nothing else is relayed to the node', () => {
    expect(requirePayloadObject({ payload: 'ABCD', extra: 'x' }, 'signedFoo')).toBe(
      JSON.stringify({ payload: 'ABCD' }),
    );
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['not an object', 'ABCD'],
    ['missing payload field', {}],
    ['non-string payload field', { payload: 123 }],
  ])('rejects %s', (_label, value) => {
    expect(() => requirePayloadObject(value, 'signedFoo')).toThrow(ValidationError);
  });
});

describe('requireCosignature', () => {
  it('accepts a well-formed cosignature', () => {
    expect(requireCosignature(VALID_COSIGNATURE)).toEqual(VALID_COSIGNATURE);
  });

  it.each([
    ['missing', undefined],
    ['missing version', { ...VALID_COSIGNATURE, version: undefined }],
    ['non-hex signerPublicKey', { ...VALID_COSIGNATURE, signerPublicKey: 'z'.repeat(64) }],
    ['too-short signature', { ...VALID_COSIGNATURE, signature: 'b'.repeat(127) }],
    ['non-hex parentHash', { ...VALID_COSIGNATURE, parentHash: 'z'.repeat(64) }],
    ['non-decimal version', { ...VALID_COSIGNATURE, version: 'x'.repeat(1000) }],
  ])('rejects %s', (_label, value) => {
    expect(() => requireCosignature(value)).toThrow(ValidationError);
  });

  it('keeps only the four cosignature fields, so nothing else is relayed to the node', () => {
    expect(requireCosignature({ ...VALID_COSIGNATURE, extra: 'x'.repeat(1000) })).toEqual(VALID_COSIGNATURE);
  });
});

describe('requestBody', () => {
  it('passes through a plain object body', () => {
    expect(requestBody({ a: 1 })).toEqual({ a: 1 });
  });

  it.each([
    ['undefined (no body sent)', undefined],
    ['null', null],
    ['a string (wrong content-type)', 'not json'],
  ])('normalizes %s to an empty object', (_label, value) => {
    expect(requestBody(value)).toEqual({});
  });
});
