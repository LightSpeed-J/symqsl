/** Pairs recorded in one period, with when the period started and when its last pair was recorded. */
interface Generation {
  readonly pairs: Set<string>; // "<keyid>:<nonce>"
  readonly startedWall: number;
  readonly startedMonotonic: number;
  lastRecordWall: number;
  lastRecordMonotonic: number;
}

function newGeneration(wall: number, monotonic: number): Generation {
  return {
    pairs: new Set(),
    startedWall: wall,
    startedMonotonic: monotonic,
    lastRecordWall: wall,
    lastRecordMonotonic: monotonic,
  };
}

/**
 * In-memory replay-prevention cache for `(keyid, nonce)` pairs. Single-process only — see
 * docs/architecture/architecture.md §4.3, which already flags that horizontal scaling will need a
 * shared store here.
 *
 * Two generations of pairs: `record` writes to `current`, and once `current` has covered `ttlMs`
 * and `previous` has expired (see below), `current` becomes `previous` and the old `previous` is
 * dropped whole. Every call costs O(1) whatever the cache's size. An earlier version scanned the whole cache on every
 * `has` — which runs before the signature is verified — and since a valid signature is free to
 * make, many source addresses could grow the cache and the per-request cost together into an O(n²)
 * event-loop stall. Deleting expired entries one by one from the front of a `Map` is not enough
 * either: V8 leaves a hole per deletion until the next rehash, and each new iteration walks past
 * them all.
 *
 * A generation is dropped only once `ttlMs` has passed since its *last* recording on both the wall
 * clock and a monotonic clock; until then the rotation waits. The request's `created` is checked
 * against the wall clock, so after a wall-clock step back (even one that follows a step forward) a
 * pair must not be forgotten on monotonic time alone, and after a step forward the monotonic clock
 * keeps it from being forgotten early. A pair is therefore kept for at least `ttlMs` on both clocks,
 * whatever the clocks do; with steady clocks, for at most just under `3 × ttlMs`. A clock step only
 * delays dropping.
 */
export class NonceCache {
  private readonly wallNow: () => number;
  private readonly monotonicNow: () => number;
  private current: Generation;
  private previous: Generation;

  /** For tests: one function stands in for both clocks, or each clock can be given. */
  constructor(
    private readonly ttlMs: number,
    now?: (() => number) | { wall: () => number; monotonic: () => number },
  ) {
    this.wallNow = typeof now === 'function' ? now : (now?.wall ?? Date.now);
    this.monotonicNow = typeof now === 'function' ? now : (now?.monotonic ?? (() => performance.now()));
    this.current = newGeneration(this.wallNow(), this.monotonicNow());
    this.previous = newGeneration(this.wallNow(), this.monotonicNow());
  }

  /** Whether every pair in `generation` was recorded at least `ttlMs` ago on both clocks. */
  private isExpired(generation: Generation, wall: number, monotonic: number): boolean {
    return (
      generation.pairs.size === 0 ||
      (wall - generation.lastRecordWall >= this.ttlMs && monotonic - generation.lastRecordMonotonic >= this.ttlMs)
    );
  }

  /**
   * Starts a new generation once `current` has covered `ttlMs`, but only if `previous` can be
   * dropped; otherwise `current` keeps growing until it can. If `current` has expired too, both go.
   */
  private rotate(): void {
    const wall = this.wallNow();
    const monotonic = this.monotonicNow();
    const covered = Math.min(wall - this.current.startedWall, monotonic - this.current.startedMonotonic);
    if (covered < this.ttlMs || !this.isExpired(this.previous, wall, monotonic)) return;
    this.previous = this.isExpired(this.current, wall, monotonic) ? newGeneration(wall, monotonic) : this.current;
    this.current = newGeneration(wall, monotonic);
  }

  /**
   * Returns `true` (and records the pair) the first time `(keyid, nonce)` is seen; `false` on
   * replay. A convenience for callers that don't need to defer recording — e.g. tests. The real
   * request-verification path (`requestVerifier.ts`) does NOT use this: it needs to defer recording
   * until a signature is confirmed valid, so it calls `has`/`record` directly instead (see their
   * doc comments). Do not switch `requestVerifier.ts` to this method — that would reintroduce the
   * record-before-verify ordering a security-critic review found exploitable (TODO-028 round 1).
   */
  checkAndRecord(keyid: string, nonce: string): boolean {
    if (this.has(keyid, nonce)) return false;
    this.record(keyid, nonce);
    return true;
  }

  /** Peeks whether `(keyid, nonce)` has already been recorded, without recording it. Paired with
   * `record` so a caller can defer recording until some other condition (e.g. signature validity)
   * is confirmed — see `requestVerifier.ts`, which checks here before verifying a signature but
   * only calls `record` after the signature is confirmed valid, so an attacker who doesn't hold a
   * valid signature can never burn a nonce out from under its legitimate owner. */
  has(keyid: string, nonce: string): boolean {
    this.rotate();
    const key = `${keyid}:${nonce}`;
    return this.current.pairs.has(key) || this.previous.pairs.has(key);
  }

  /** Unconditionally records `(keyid, nonce)` as used. */
  record(keyid: string, nonce: string): void {
    this.rotate();
    this.current.pairs.add(`${keyid}:${nonce}`);
    this.current.lastRecordWall = Math.max(this.current.lastRecordWall, this.wallNow());
    this.current.lastRecordMonotonic = this.monotonicNow();
  }

  /** The number of pairs kept (some may be past `ttlMs` but not yet dropped). */
  get size(): number {
    this.rotate();
    return this.current.pairs.size + this.previous.pairs.size;
  }
}
