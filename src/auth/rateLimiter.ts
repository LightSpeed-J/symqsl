const DEFAULT_WINDOW_MS = 60_000;

/**
 * A simple fixed-window request counter, keyed by an arbitrary identifier (a signer's keyid, or a
 * client IP for unauthenticated callers). Deliberately simple: only the `free` tier exists today
 * (see docs/external-design/external-design.md §3.7), and — like `NonceCache` — this is
 * single-process/in-memory only (docs/architecture/architecture.md §4.3).
 */
export class FixedWindowRateLimiter {
  private readonly windows = new Map<string, { windowStart: number; count: number }>();
  private lastSweptAtMs = -Infinity;

  constructor(
    private readonly limit: number,
    private readonly windowMs: number = DEFAULT_WINDOW_MS,
    // Monotonic: a wall clock stepped back would keep every window open, refusing a key that used
    // up its budget until the clock caught up again.
    private readonly now: () => number = () => performance.now(),
  ) {}

  // `checkAndConsume` below treats a lapsed window as "start fresh" via the same
  // `nowMs - entry.windowStart >= this.windowMs` condition, so sweeping is purely a memory
  // reclamation pass, not a correctness one. Still needed: a stream of distinct keys (e.g. an
  // unauthenticated caller with a rotating source IP) would otherwise leave one permanent `Map`
  // entry per key for the life of the process (security-critic finding, TODO-028 round 1, Medium).
  //
  // Amortized to at most once per `windowMs`, rather than on every call: every raw HTTP request
  // reaches this limiter, so a full-map scan on every call would be an O(current size) CPU cost per
  // request, which an attacker with many distinct source IPs could turn into an O(n²)
  // event-loop-starvation DoS (security-critic finding, TODO-028 round 2, Medium). Unlike
  // `NonceCache`, it cannot drop whole generations at once: each key's window starts at its own
  // time, and dropping a key mid-window would forget its count and let it past the limit. Capping
  // the sweep frequency keeps the amortized per-request cost O(1) while still reclaiming memory.
  private sweep(nowMs: number): void {
    if (nowMs - this.lastSweptAtMs < this.windowMs) return;
    this.lastSweptAtMs = nowMs;
    for (const [key, entry] of this.windows) {
      if (nowMs - entry.windowStart >= this.windowMs) this.windows.delete(key);
    }
  }

  /** Returns `true` and consumes one unit of budget if `key` is under its limit for the current window. */
  checkAndConsume(key: string): boolean {
    const nowMs = this.now();
    this.sweep(nowMs);
    const entry = this.windows.get(key);
    // A lapsed window starts afresh here, whether or not the sweep (at most once per window) has
    // reached it yet: otherwise a key that used up its budget stays refused until that sweep, up to
    // almost two windows.
    if (!entry || nowMs - entry.windowStart >= this.windowMs) {
      this.windows.set(key, { windowStart: nowMs, count: 1 });
      return true;
    }
    if (entry.count >= this.limit) return false;
    entry.count += 1;
    return true;
  }

  /** Exposed for tests: the number of distinct keys currently tracked. */
  get size(): number {
    return this.windows.size;
  }
}
