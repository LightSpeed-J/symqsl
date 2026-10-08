/**
 * Caps how many instances of a long-running operation may be in flight at once, both in total and
 * per key. `POST /qsl` holds its request open for up to the full hash-lock confirmation wait while
 * polling the Symbol node, so the per-caller rate limit alone doesn't bound how many such waits pile
 * up (risk R7 / TODO-015). The total cap bounds load on the shared node; the per-key cap (keyed by
 * the transactions' signer) stops a single account from occupying every slot and locking everyone
 * else out (security-critic finding, TODO-015 round 1, High). Like `FixedWindowRateLimiter`, it is
 * single-process/in-memory only (docs/architecture/architecture.md §4.3).
 */
export class ConcurrencyLimiter {
  private total = 0;
  private readonly perKey = new Map<string, number>();

  constructor(
    private readonly totalLimit: number,
    private readonly perKeyLimit: number,
  ) {}

  /** Runs `operation` if a slot is free for `key` and returns its result; returns `undefined` without running it otherwise. */
  async tryRun<T>(key: string, operation: () => Promise<T>): Promise<{ value: T } | undefined> {
    const keyCount = this.perKey.get(key) ?? 0;
    if (this.total >= this.totalLimit || keyCount >= this.perKeyLimit) return undefined;
    this.total += 1;
    this.perKey.set(key, keyCount + 1);
    try {
      return { value: await operation() };
    } finally {
      this.total -= 1;
      const remaining = (this.perKey.get(key) ?? 1) - 1;
      if (remaining === 0) this.perKey.delete(key);
      else this.perKey.set(key, remaining);
    }
  }

  /** Exposed for tests: the number of operations currently in flight, in total and for `key`. */
  size(key?: string): number {
    return key === undefined ? this.total : (this.perKey.get(key) ?? 0);
  }
}
