import { describe, expect, it } from 'vitest';
import {
  envValueOr,
  parseBoolean,
  parsePort,
  parsePositiveBlocks,
  parsePositiveInteger,
  parsePublicAuthority,
  parseXymAmount,
} from './envParsers.js';

describe('environment setting parsers (TODO-035 (2))', () => {
  it('treats an empty value as unset', () => {
    expect(envValueOr({ A: '' }, 'A', 'x')).toBe('x');
    expect(envValueOr({ A: '5' }, 'A', 'x')).toBe('5');
  });

  it('accepts only plain positive decimal integers', () => {
    expect(parsePositiveInteger('N', '30')).toBe(30);
    for (const bad of ['0', '-1', '1.5', '1e3', '0x10', 'ten', ' 5']) {
      expect(() => parsePositiveInteger('N', bad)).toThrow('N must be a positive integer');
    }
  });

  it('bounds ports', () => {
    expect(parsePort('PORT', '3000')).toBe(3000);
    expect(() => parsePort('PORT', '65536')).toThrow('1 to 65535');
  });

  it('accepts XYM amounts with up to 6 decimal places', () => {
    expect(parseXymAmount('X', '10')).toBe(10);
    expect(parseXymAmount('X', '0.000001')).toBe(0.000001);
    for (const bad of ['0', '10,5', '1.1234567', '-1', 'abc', '9000000001']) {
      expect(() => parseXymAmount('X', bad)).toThrow('X must be a positive XYM amount');
    }
  });

  it('accepts positive whole block counts', () => {
    expect(parsePositiveBlocks('B', '5760')).toBe(5760n);
    for (const bad of ['0', '5760.5', 'abc']) expect(() => parsePositiveBlocks('B', bad)).toThrow('whole number');
  });

  it('accepts exactly true or false', () => {
    expect(parseBoolean('W', 'TRUE')).toBe(true);
    expect(() => parseBoolean('W', 'no')).toThrow('"true" or "false"');
  });
});

describe('PUBLIC_AUTHORITY (TODO-029)', () => {
  it('accepts a host[:port] and normalizes it, or from-host', () => {
    expect(parsePublicAuthority('Symqsl.Example.org:443')).toBe('symqsl.example.org');
    expect(parsePublicAuthority('[::1]:3000')).toBe('[::1]:3000');
    expect(parsePublicAuthority('from-host')).toBe('from-host');
    expect(parsePublicAuthority(undefined)).toBeUndefined();
  });

  it('refuses a scheme, a path, whitespace or a non-punycode international name', () => {
    for (const bad of ['https://symqsl.example.org', 'symqsl.example.org/', 'a b', 'user@host', 'bücher.de']) {
      expect(() => parsePublicAuthority(bad)).toThrow('PUBLIC_AUTHORITY must be');
    }
  });
});
