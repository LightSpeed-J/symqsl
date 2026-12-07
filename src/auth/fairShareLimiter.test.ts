import { afterEach, describe, expect, it, vi } from 'vitest';
import { reserveKey } from './clientKey.js';
import { FairShareRateLimiter } from './fairShareLimiter.js';

const key = (ip: string) => reserveKey({ ip });

describe('FairShareRateLimiter (TODO-062)', () => {
  it('lets a newcomer through after a few sources have drained the shared half', () => {
    const limiter = new FairShareRateLimiter(20, () => 0);
    let attackerGot = 0;
    for (let round = 0; round < 10; round++) {
      for (let i = 0; i < 5; i++) if (limiter.checkAndConsume(key(`198.51.100.${i}`))) attackerGot++;
    }
    expect(attackerGot).toBe(10); // the shared half only: none of them may touch the reserve
    expect(limiter.checkAndConsume(key('203.0.113.7'))).toBe(true);
    expect(limiter.checkAndConsume(key('203.0.113.7'))).toBe(true);
    expect(limiter.checkAndConsume(key('203.0.113.7'))).toBe(false); // the reserve cap is 2
  });

  it('never exceeds the overall limit', () => {
    const limiter = new FairShareRateLimiter(6, () => 0);
    let granted = 0;
    for (let i = 0; i < 50; i++) if (limiter.checkAndConsume(key(`192.0.2.${i}`))) granted++;
    expect(granted).toBe(6);
  });

  it('counts the many /64s of one IPv6 /48 as one unit in the reserve', () => {
    const limiter = new FairShareRateLimiter(100, () => 0);
    for (let i = 0; i < 50; i++) limiter.checkAndConsume(key(`192.0.2.${i}`)); // the shared half is gone
    let granted = 0;
    for (let i = 0; i < 100; i++) {
      if (limiter.checkAndConsume(key(`2001:db8:1:${(i * 0x101).toString(16)}::1`))) granted++;
    }
    expect(granted).toBe(2);
  });

  it('is plain first-come for a limit of 1, and starts afresh in the next window', () => {
    let now = 0;
    const limiter = new FairShareRateLimiter(1, () => now);
    expect(limiter.checkAndConsume(key('192.0.2.1'))).toBe(true);
    expect(limiter.checkAndConsume(key('192.0.2.2'))).toBe(false);
    now = 60_000;
    expect(limiter.checkAndConsume(key('192.0.2.2'))).toBe(true);
  });
  describe('default clock', () => {
    afterEach(() => vi.restoreAllMocks());

    it('measures the window on the monotonic clock, so a wall clock stepped back does not keep it drained', () => {
      let monotonic = 1_000;
      vi.spyOn(performance, 'now').mockImplementation(() => monotonic);
      const wall = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-08T00:00:00Z'));
      const limiter = new FairShareRateLimiter(1);
      expect(limiter.checkAndConsume(key('192.0.2.1'))).toBe(true);
      expect(limiter.checkAndConsume(key('192.0.2.2'))).toBe(false);
      wall.mockReturnValue(Date.parse('2026-12-07T00:00:00Z')); // the wall clock steps back a day
      monotonic += 60_000;
      expect(limiter.checkAndConsume(key('192.0.2.2'))).toBe(true);
    });
  });
});

describe('reserveKey', () => {
  it('is the /48 of an IPv6 address and the address itself for IPv4', () => {
    expect(key('2001:db8:1:2345::1')).toBe('2001:db8:1::/48');
    expect(key('::ffff:192.0.2.1')).toBe('192.0.2.1');
    expect(key('192.0.2.1')).toBe('192.0.2.1');
  });
});
