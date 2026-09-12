import { describe, expect, it } from 'vitest';
import { requireHexKey, requireQslCardData, ValidationError } from './validation.js';

const VALID_QSL_DATA = {
  fromCallsign: 'JA1ZZZ',
  toCallsign: 'JA2YYY',
  qsoDateTimeUtc: '2026-09-12T10:00:00Z',
  band: '7MHz',
  mode: 'CW',
  rstSent: '599',
  rstReceived: '599',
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

describe('requireQslCardData', () => {
  it('accepts a fully-populated object', () => {
    expect(requireQslCardData(VALID_QSL_DATA)).toEqual(VALID_QSL_DATA);
  });

  it('rejects a missing value', () => {
    expect(() => requireQslCardData(undefined)).toThrow(ValidationError);
  });

  it.each(Object.keys(VALID_QSL_DATA))('rejects a missing %s field', (field) => {
    const { [field]: _omitted, ...incomplete } = VALID_QSL_DATA;
    expect(() => requireQslCardData(incomplete)).toThrow(ValidationError);
  });
});
