/**
 * Caps how many instances of a long-running operation may be in flight at once. `POST /qsl` holds
 * its request open for up to the full hash-lock confirmation wait while polling the Symbol node, so
 * the per-caller rate limit alone doesn't bound how many such waits pile up across many callers
 * (risk R7 / TODO-015) — this does, process-wide. Like `FixedWindowRateLimiter`, it is
 * single-process/in-memory only (docs/architecture/architecture.md §4.3).
 */
export class ConcurrencyLimiter {
  private inFlight = 0;

  constructor(private readonly limit: number) {}

  /** Runs `operation` if a slot is free and returns its result; returns `undefined` without running it otherwise. */
  async tryRun<T>(operation: () => Promise<T>): Promise<{ value: T } | undefined> {
    if (this.inFlight >= this.limit) return undefined;
    this.inFlight += 1;
    try {
      return { value: await operation() };
    } finally {
      this.inFlight -= 1;
    }
  }

  /** Exposed for tests: the number of operations currently in flight. */
  get size(): number {
    return this.inFlight;
  }
}
