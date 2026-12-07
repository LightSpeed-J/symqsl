const DEFAULT_WINDOW_MS = 60_000;

/**
 * A process-wide per-minute budget that a few sources can't use up for everyone (TODO-062). The
 * plain first-come budget (`FixedWindowRateLimiter` keyed `'global'`) fell to about ten source
 * addresses sending at their per-source limit: every genuine request then got 429 for the rest of
 * the minute. Here the budget is split:
 *
 * - the **shared** half (the first `limit - floor(limit / 2)` requests of a window) goes
 *   first-come, as before;
 * - the **reserve** (the rest) is open only to a reserve unit — an IPv4 address or an IPv6 /48
 *   (`reserveKey`) — that has made fewer than {@link RESERVE_CAP} requests this window.
 *
 * Whoever drained the shared half has used far more than the cap, so they can't touch the reserve,
 * while a unit that hasn't been heard from yet still gets a request or two through. Draining the
 * reserve too takes about `reserve / RESERVE_CAP` distinct units per window — IPv4 addresses or
 * IPv6 /48s alike (a /48 is the cheapest IPv6 unit to obtain, so the /64s inside one share a cap).
 *
 * Single-process and in-memory, like the other limiters. All counts are dropped when a window ends,
 * and a count is only stored for a granted request, so memory stays within `limit` entries.
 */
export class FairShareRateLimiter {
  private windowStart = -Infinity;
  private total = 0;
  private readonly counts = new Map<string, number>();

  constructor(
    private readonly limit: number,
    // Monotonic: a wall clock stepped back would keep a drained window open, refusing everyone
    // until the clock caught up again.
    private readonly now: () => number = () => performance.now(),
    private readonly windowMs: number = DEFAULT_WINDOW_MS,
  ) {}

  /** Returns `true` and counts the request if the budget allows it for this reserve unit. */
  checkAndConsume(reserveKey: string): boolean {
    const nowMs = this.now();
    if (nowMs - this.windowStart >= this.windowMs) {
      this.windowStart = nowMs;
      this.total = 0;
      this.counts.clear();
    }
    if (this.total >= this.limit) return false;
    const used = this.counts.get(reserveKey) ?? 0;
    const inReserve = this.total >= this.limit - Math.floor(this.limit / 2);
    if (inReserve && used >= RESERVE_CAP) return false;
    this.total += 1;
    this.counts.set(reserveKey, used + 1);
    return true;
  }
}

/** How many requests a reserve unit may have made this window and still use the reserve. */
export const RESERVE_CAP = 2;
