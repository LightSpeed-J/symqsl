import { describe, expect, it } from 'vitest';
import {
  authModeFromEnv,
  envValueOr,
  exposureHints,
  isLoopbackHost,
  parseBoolean,
  parsePort,
  parsePositiveBlocks,
  parsePositiveInteger,
  parseMicroXymAmount,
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

describe('HASH_LOCK_AMOUNT_XYM in micro-XYM (TODO-091)', () => {
  it('converts from the decimal digits, without float rounding', () => {
    expect(parseMicroXymAmount('X', '10')).toBe(10_000_000n);
    expect(parseMicroXymAmount('X', '0.000001')).toBe(1n);
    expect(parseMicroXymAmount('X', '10.000001')).toBe(10_000_001n);
    expect(parseMicroXymAmount('X', '1234567890.123456')).toBe(1_234_567_890_123_456n);
    expect(parseMicroXymAmount('X', '9000000000')).toBe(9_000_000_000_000_000n);
    // The old Math.round(Number(raw) * 1e6) gave 4367119827080278 here, 1 micro-XYM too much.
    expect(parseMicroXymAmount('X', '4367119827.080277')).toBe(4_367_119_827_080_277n);
  });

  it('refuses a value the JSON number in GET /network/params cannot carry exactly', () => {
    // A double holds it as 8999999999.999998, which clients would lock instead.
    expect(() => parseMicroXymAmount('X', '8999999999.999999')).toThrow('X cannot be sent exactly as a JSON number');
  });

  it('keeps the rules of parseXymAmount', () => {
    for (const bad of ['0', '-1', '1.0000001', '1e3', '0x10', '', ' 1', '9000000000.000001']) {
      expect(() => parseMicroXymAmount('X', bad)).toThrow('X must be a positive XYM amount');
    }
  });
});

describe('AUTH_MODE (TODO-093)', () => {
  it('defaults to observation only when unset', () => {
    expect(authModeFromEnv({})).toBe('observation');
    expect(authModeFromEnv({ AUTH_MODE: 'observation' })).toBe('observation');
    expect(authModeFromEnv({ AUTH_MODE: 'required' })).toBe('required');
  });

  it('refuses an empty value instead of falling back to observation', () => {
    expect(() => authModeFromEnv({ AUTH_MODE: '' })).toThrow('AUTH_MODE is set but empty');
  });

  it('refuses any other value', () => {
    expect(() => authModeFromEnv({ AUTH_MODE: 'Required' })).toThrow('AUTH_MODE must be');
    expect(() => authModeFromEnv({ AUTH_MODE: ' required' })).toThrow('AUTH_MODE must be');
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

describe('isLoopbackHost (TODO-088)', () => {
  it('accepts only addresses reachable from this machine alone', () => {
    for (const host of [
      '127.0.0.1',
      '127.1.2.3',
      'localhost',
      'LOCALHOST',
      '::1',
      '0:0:0:0:0:0:0:1',
      '::ffff:127.0.0.1',
    ]) {
      expect(isLoopbackHost(host), host).toBe(true);
    }
    for (const host of [
      '0.0.0.0',
      '::',
      '192.168.1.10',
      '10.0.0.1',
      '128.0.0.1',
      '127.0.0.256',
      'example.org',
      '::ffff:10.0.0.1',
      '',
      '127.0.0.1.example.org',
      '0127.0.0.1',
      'localhost.example.org',
    ]) {
      expect(isLoopbackHost(host), host).toBe(false);
    }
  });
});

describe('exposureHints (TODO-088)', () => {
  it('names each setting suggesting other machines can reach the server', () => {
    const local = { host: '127.0.0.1', trustProxy: undefined, publicAuthority: undefined };
    expect(exposureHints(local)).toEqual([]);
    expect(exposureHints({ ...local, publicAuthority: 'localhost:3000' })).toEqual([]);
    expect(exposureHints({ ...local, publicAuthority: '[::1]:3000' })).toEqual([]);
    expect(exposureHints({ ...local, publicAuthority: 'localhost' })).toEqual([]);
    expect(exposureHints({ ...local, host: '0.0.0.0' })).toEqual(['HOST=0.0.0.0']);
    expect(exposureHints({ ...local, publicAuthority: 'from-host' })).toEqual(['PUBLIC_AUTHORITY=from-host']);
    expect(exposureHints({ ...local, publicAuthority: '127.0.0.1.example.org' })).toEqual([
      'PUBLIC_AUTHORITY=127.0.0.1.example.org',
    ]);
    expect(exposureHints({ ...local, trustProxy: 1 })).toEqual(['TRUST_PROXY is set']);
    expect(exposureHints({ ...local, publicAuthority: 'qsl.example.org' })).toEqual([
      'PUBLIC_AUTHORITY=qsl.example.org',
    ]);
    expect(exposureHints({ host: '::', trustProxy: 'loopback', publicAuthority: '[2001:db8::1]:443' })).toEqual([
      'HOST=::',
      'TRUST_PROXY is set',
      'PUBLIC_AUTHORITY=[2001:db8::1]:443',
    ]);
  });
});
