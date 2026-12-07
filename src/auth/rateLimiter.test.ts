import { afterEach, describe, expect, it, vi } from 'vitest';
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

  it('resets a key once its own window lapses, even before the next sweep', () => {
    // The sweep runs at most once per window and here falls before 'a' starts its window, so
    // only checkAndConsume's own lapse check can restart 'a' on time (not at the next sweep,
    // almost two windows later).
    let now = 0;
    const limiter = new FixedWindowRateLimiter(1, 1000, () => now);

    expect(limiter.checkAndConsume('other')).toBe(true); // first call: the sweep runs at 0
    now = 500;
    expect(limiter.checkAndConsume('a')).toBe(true); // 'a' window: 500..1500
    expect(limiter.checkAndConsume('a')).toBe(false);
    now = 1000;
    expect(limiter.checkAndConsume('a')).toBe(false); // sweep at 1000; 'a' still in its window
    now = 1499;
    expect(limiter.checkAndConsume('a')).toBe(false);
    now = 1500;
    expect(limiter.checkAndConsume('a')).toBe(true); // next sweep would be at 2000
    expect(limiter.checkAndConsume('a')).toBe(false); // the fresh window has a budget of 1 again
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

  describe('default clock', () => {
    afterEach(() => vi.restoreAllMocks());

    it('measures windows on the monotonic clock, so a wall clock stepped back does not keep a key refused', () => {
      let monotonic = 1_000;
      vi.spyOn(performance, 'now').mockImplementation(() => monotonic);
      const wall = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-08T00:00:00Z'));
      const limiter = new FixedWindowRateLimiter(1);
      expect(limiter.checkAndConsume('k')).toBe(true);
      expect(limiter.checkAndConsume('k')).toBe(false);
      wall.mockReturnValue(Date.parse('2026-12-07T00:00:00Z')); // the wall clock steps back a day
      monotonic += 60_000;
      expect(limiter.checkAndConsume('k')).toBe(true);
    });
  });
});
