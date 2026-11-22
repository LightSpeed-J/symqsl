import { describe, expect, it } from 'vitest';
import { announcedOutcome, assertBalanceCovers, failureHint, formatMicroXym } from './chainStatus.js';

const ADDRESS = '98561E4671A16BC52DAA6AD6691E8A63225B4EC08248E23F';

describe('formatMicroXym', () => {
  it('prints whole and fractional XYM without trailing zeros', () => {
    expect(formatMicroXym(10_000_000n)).toBe('10 XYM');
    expect(formatMicroXym(10_500_000n)).toBe('10.5 XYM');
    expect(formatMicroXym(1n)).toBe('0.000001 XYM');
  });
});

describe('assertBalanceCovers (TODO-058 (2))', () => {
  it('passes when the balance covers the cost', () => {
    expect(assertBalanceCovers({ address: ADDRESS.toLowerCase(), amount: '20000000' }, ADDRESS, 10_100_000n, 'x')).toBe(
      20_000_000n,
    );
  });

  it('stops before sending when the balance is short', () => {
    expect(() => assertBalanceCovers({ address: ADDRESS, amount: '50000' }, ADDRESS, 60_000n, 'the claim fee')).toThrow(
      'holds 0.05 XYM, but the claim fee needs up to 0.06 XYM',
    );
  });

  it('refuses a malformed answer or one for another account', () => {
    expect(() => assertBalanceCovers({ address: ADDRESS, amount: '-1' }, ADDRESS, 1n, 'x')).toThrow('malformed');
    expect(() => assertBalanceCovers({ address: 'AB'.repeat(24), amount: '9' }, ADDRESS, 1n, 'x')).toThrow(
      'another account',
    );
  });
});

describe('announcedOutcome', () => {
  it('maps the node groups', () => {
    expect(announcedOutcome({ group: 'confirmed' })).toEqual({ kind: 'confirmed' });
    expect(announcedOutcome({ group: 'unconfirmed' })).toEqual({ kind: 'pending' });
    expect(announcedOutcome({ group: 'failed', code: 'Failure_Core_Insufficient_Balance' })).toEqual({
      kind: 'failed',
      code: 'Failure_Core_Insufficient_Balance',
    });
  });

  it('never passes on a malformed code or group', () => {
    expect(announcedOutcome({ group: 'failed', code: 'x\nFAKE' })).toEqual({ kind: 'failed', code: 'unknown' });
    expect(announcedOutcome({ group: 42 })).toEqual({ kind: 'unknown' });
  });
});

describe('failureHint', () => {
  it('explains the common refusals', () => {
    expect(failureHint('Failure_Core_Insufficient_Balance')).toContain('too little XYM');
    expect(failureHint('Failure_Something_Else')).toBeUndefined();
  });
});
