/**
 * In-memory replay-prevention cache for `(keyid, nonce)` pairs. Single-process only — see
 * docs/architecture/architecture.md §4.3, which already flags that horizontal scaling will need a
 * shared store here.
 */
export class NonceCache {
  private readonly seen = new Map<string, number>(); // "<keyid>:<nonce>" -> expiry (ms epoch)

  constructor(
    private readonly ttlMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  private sweep(): void {
    const nowMs = this.now();
    for (const [key, expiry] of this.seen) {
      if (expiry <= nowMs) this.seen.delete(key);
    }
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
    this.sweep();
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
    this.sweep();
    return this.seen.has(`${keyid}:${nonce}`);
  }

  /** Unconditionally records `(keyid, nonce)` as used. */
  record(keyid: string, nonce: string): void {
    this.seen.set(`${keyid}:${nonce}`, this.now() + this.ttlMs);
  }

  get size(): number {
    this.sweep();
    return this.seen.size;
  }
}
