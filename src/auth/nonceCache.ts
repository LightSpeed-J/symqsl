/**
 * The last fifth of the cache is kept for sources holding fewer than this many pairs. A source at
 * the full per-/64 signed-request rate holds about 40-60 (two to three TTLs' worth at 10 a
 * minute), so honest sources still get in when units holding their whole share have filled the rest.
 */
const RESERVE_FOR_SOURCES_BELOW = 64;
const RESERVED_FRACTION = 0.2;

/** Pairs recorded in one period, with when the period started and when its last pair was recorded. */
interface Generation {
  readonly pairs: Set<string>; // "<keyid>:<nonce>"
  /** How many of `pairs` each source (`reserveKey`) recorded. */
  readonly perSource: Map<string, number>;
  readonly startedWall: number;
  readonly startedMonotonic: number;
  lastRecordWall: number;
  lastRecordMonotonic: number;
}

function newGeneration(wall: number, monotonic: number): Generation {
  return {
    pairs: new Set(),
    perSource: new Map(),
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
 * delays dropping; `admits` caps the memory meanwhile.
 */
export class NonceCache {
  private readonly wallNow: () => number;
  private readonly monotonicNow: () => number;
  private current: Generation;
  private previous: Generation;

  private readonly maxEntries: number;
  private readonly maxEntriesPerSource: number;

  constructor(
    private readonly ttlMs: number,
    options: {
      /** Most pairs kept in all; see `admits`. */
      maxEntries?: number;
      /** Most pairs one source keeps; defaults to 1% of `maxEntries` (at least 1). See `admits`. */
      maxEntriesPerSource?: number;
      /** For tests: one function standing in for both clocks. */
      now?: () => number;
      /** For tests: each clock on its own. */
      clocks?: { wall: () => number; monotonic: () => number };
    } = {},
  ) {
    this.maxEntries = options.maxEntries ?? Number.POSITIVE_INFINITY;
    this.maxEntriesPerSource = options.maxEntriesPerSource ?? Math.max(1, Math.floor(this.maxEntries / 100));
    // NaN or a non-positive limit would silently disable or invert the cap.
    for (const limit of [this.maxEntries, this.maxEntriesPerSource]) {
      if (!(limit >= 1)) throw new Error(`NonceCache limits must be at least 1, got ${limit}`);
    }
    this.wallNow = options.now ?? options.clocks?.wall ?? Date.now;
    this.monotonicNow = options.now ?? options.clocks?.monotonic ?? (() => performance.now());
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
  checkAndRecord(keyid: string, nonce: string, source = ''): boolean {
    if (this.has(keyid, nonce)) return false;
    this.record(keyid, nonce, source);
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

  /** Unconditionally records `(keyid, nonce)` as used, counted against `source` (see `admits`). */
  record(keyid: string, nonce: string, source = ''): void {
    this.rotate();
    this.current.pairs.add(`${keyid}:${nonce}`);
    this.current.perSource.set(source, (this.current.perSource.get(source) ?? 0) + 1);
    this.current.lastRecordWall = Math.max(this.current.lastRecordWall, this.wallNow());
    this.current.lastRecordMonotonic = this.monotonicNow();
  }

  /**
   * Whether a new pair from `source` (`reserveKey`: an IPv4 address or an IPv6 /48) may be
   * recorded: `'full'` once the cache holds `maxEntries` pairs, `'source-full'` once `source`
   * itself holds `maxEntriesPerSource`. A caller must then refuse the request instead of recording
   * it: pairs are never evicted to make room, since forgetting one before `ttlMs` would let its
   * request be replayed. The per-source share keeps one cheap source (one /48 holds 65,536 /64s,
   * and valid signatures cost nothing) from filling the cache and locking everyone else out, and the
   * reserve (the last fifth, for sources holding fewer than 64 pairs) makes filling it take about
   * 80 /48s plus over 300 more small sources; the total bounds memory against many sources and
   * while a wall-clock step back holds the rotation.
   */
  admits(source: string): 'ok' | 'full' | 'source-full' {
    const size = this.size;
    if (size >= this.maxEntries) return 'full';
    const held = (this.current.perSource.get(source) ?? 0) + (this.previous.perSource.get(source) ?? 0);
    if (held >= this.maxEntriesPerSource) return 'source-full';
    // The reserve: once the cache is four-fifths full, only small holders may add.
    if (size >= this.maxEntries * (1 - RESERVED_FRACTION) && held >= RESERVE_FOR_SOURCES_BELOW) return 'source-full';
    return 'ok';
  }

  /** The number of pairs kept (some may be past `ttlMs` but not yet dropped). */
  get size(): number {
    this.rotate();
    return this.current.pairs.size + this.previous.pairs.size;
  }
}
