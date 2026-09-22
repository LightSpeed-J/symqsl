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
    private readonly now: () => number = Date.now,
  ) {}

  // Unlike `NonceCache` (which sweeps on every access), an entry here can't just be deleted once
  // its window lapses — `checkAndConsume` below already treats a lapsed window as "start fresh" via
  // the same `nowMs - entry.windowStart >= this.windowMs` condition, so sweeping is purely a memory
  // reclamation pass, not a correctness one. Still needed: a stream of distinct keys (e.g. an
  // unauthenticated caller with a rotating source IP) would otherwise leave one permanent `Map`
  // entry per key for the life of the process (security-critic finding, TODO-028 round 1, Medium).
  //
  // Amortized to at most once per `windowMs`, rather than on every call: `NonceCache` can afford a
  // full-map scan per access because reaching `record()` requires a well-formed, correctly-timed,
  // *validly signed* request, which bounds how fast an attacker can grow it. This limiter has no
  // such gate — every raw HTTP request reaches it, keyed by `req.ip` for unauthenticated callers —
  // so sweeping on every call turned the original unbounded-memory issue into an O(current size)
  // CPU cost paid by every request, letting an attacker with many distinct source IPs turn it into
  // an O(n²) event-loop-starvation DoS (security-critic finding, TODO-028 round 2, Medium). Capping
  // sweep frequency keeps the amortized per-request cost O(1) while still reclaiming memory.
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
    if (!entry) {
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
