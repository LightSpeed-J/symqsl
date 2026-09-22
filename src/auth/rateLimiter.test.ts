import { describe, expect, it } from 'vitest';
import { FixedWindowRateLimiter } from './rateLimiter.js';

describe('FixedWindowRateLimiter', () => {
  it('allows requests up to the limit and rejects the next one within the same window', () => {
    const now = 0;
    const limiter = new FixedWindowRateLimiter(2, 1000, () => now);

    expect(limiter.checkAndConsume('a')).toBe(true);
    expect(limiter.checkAndConsume('a')).toBe(true);
    expect(limiter.checkAndConsume('a')).toBe(false);
  });

  it('tracks separate budgets per key', () => {
    const now = 0;
    const limiter = new FixedWindowRateLimiter(1, 1000, () => now);

    expect(limiter.checkAndConsume('a')).toBe(true);
    expect(limiter.checkAndConsume('b')).toBe(true);
  });

  it('resets the budget once the window rolls over', () => {
    let now = 0;
    const limiter = new FixedWindowRateLimiter(1, 1000, () => now);

    expect(limiter.checkAndConsume('a')).toBe(true);
    expect(limiter.checkAndConsume('a')).toBe(false);

    now = 1000;
    expect(limiter.checkAndConsume('a')).toBe(true);
  });

  it('sweeps stale entries so a stream of distinct keys does not grow the map forever', () => {
    // Regression test for a Medium security finding (security-critic, TODO-028 round 1): without a
    // sweep, an attacker (or organic traffic) using many distinct keys over time — trivial for
    // unauthenticated callers, since the key defaults to the caller's IP — would leave one
    // permanent entry per key for the life of the process.
    let now = 0;
    const limiter = new FixedWindowRateLimiter(5, 1000, () => now);

    limiter.checkAndConsume('a');
    limiter.checkAndConsume('b');
    limiter.checkAndConsume('c');
    expect(limiter.size).toBe(3);

    now = 1000; // all three windows have now lapsed
    limiter.checkAndConsume('d'); // any call sweeps first
    expect(limiter.size).toBe(1); // only the fresh 'd' entry remains
  });
});
