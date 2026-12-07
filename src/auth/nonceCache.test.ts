import { describe, expect, it } from 'vitest';
import { NonceCache } from './nonceCache.js';

describe('NonceCache', () => {
  it('accepts a (keyid, nonce) pair the first time and rejects it as a replay the second time', () => {
    const cache = new NonceCache(60_000);
    expect(cache.checkAndRecord('key1', 'nonceA')).toBe(true);
    expect(cache.checkAndRecord('key1', 'nonceA')).toBe(false);
  });

  it('treats the same nonce under different keyids as distinct', () => {
    const cache = new NonceCache(60_000);
    expect(cache.checkAndRecord('key1', 'nonceA')).toBe(true);
    expect(cache.checkAndRecord('key2', 'nonceA')).toBe(true);
  });

  it('has() peeks without recording; record() commits it', () => {
    const cache = new NonceCache(60_000);
    expect(cache.has('key1', 'nonceA')).toBe(false);
    expect(cache.size).toBe(0); // peeking must not record

    cache.record('key1', 'nonceA');
    expect(cache.has('key1', 'nonceA')).toBe(true);
    expect(cache.checkAndRecord('key1', 'nonceA')).toBe(false); // now a replay
  });

  it('keeps a pair for at least the TTL and forgets it after two rotations', () => {
    let now = 0;
    const cache = new NonceCache(1000, { now: () => now });

    now = 999; // recorded just before the first rotation is due
    cache.record('key1', 'nonceA');
    now = 1998;
    expect(cache.has('key1', 'nonceA')).toBe(true); // 999 ms after recording: still kept
    now = 1999;
    expect(cache.has('key1', 'nonceA')).toBe(true); // exactly the TTL: still kept
    now = 2999; // two TTLs after recording: forgotten
    expect(cache.size).toBe(0);
    expect(cache.checkAndRecord('key1', 'nonceA')).toBe(true); // no longer a replay
  });

  it('never forgets a pair early, however the lookups are spaced', () => {
    // A pair recorded at time t must be refused at every time before t + TTL, whatever rotations
    // happened in between (including after a long idle stretch).
    const ttl = 1000;
    for (const idle of [0, 500, 999, 1000, 1500, 1999, 2000, 2500, 5000]) {
      for (const offset of [0, 1, 400, 999]) {
        let now = 0;
        const cache = new NonceCache(ttl, { now: () => now });
        now = idle;
        cache.record('key', 'n');
        for (let dt = offset; dt < ttl; dt += 250) {
          now = idle + dt;
          expect(cache.has('key', 'n'), `idle ${idle}, recorded then looked up after ${dt} ms`).toBe(true);
        }
        now = idle + ttl - 1;
        expect(cache.has('key', 'n')).toBe(true);
      }
    }
  });

  it('keeps pairs when the injected clock steps backwards', () => {
    let now = 10_000;
    const cache = new NonceCache(1000, { now: () => now });
    cache.record('key1', 'first');
    now = 5_000; // clock stepped back: no rotation, nothing forgotten
    cache.record('key1', 'second');
    expect(cache.has('key1', 'first')).toBe(true);
    expect(cache.has('key1', 'second')).toBe(true);
  });

  it('keeps a pair until the TTL has passed on both the wall clock and the monotonic clock', () => {
    // `created` is checked against the wall clock: after a wall-clock step back the request is
    // still inside its window, so the monotonic clock alone must not forget the pair.
    const clocks = { wallMs: 100_000, monotonicMs: 0 };
    const cache = new NonceCache(1000, { clocks: { wall: () => clocks.wallMs, monotonic: () => clocks.monotonicMs } });
    cache.record('key', 'n');
    clocks.wallMs -= 5000; // wall clock stepped back by 5 s
    clocks.monotonicMs += 3000;
    expect(cache.has('key', 'n')).toBe(true);
    clocks.wallMs += 5999; // the wall clock is now 999 ms past the recording
    expect(cache.has('key', 'n')).toBe(true);

    // After a wall-clock step forward, the monotonic clock keeps the pair.
    const later = { wallMs: 0, monotonicMs: 0 };
    const other = new NonceCache(1000, { clocks: { wall: () => later.wallMs, monotonic: () => later.monotonicMs } });
    other.record('key', 'n');
    later.wallMs += 60_000;
    later.monotonicMs += 999;
    expect(other.has('key', 'n')).toBe(true);

    // Once the TTL has passed on both clocks, the pair is forgotten.
    later.monotonicMs += 2001;
    later.wallMs += 2001;
    expect(other.has('key', 'n')).toBe(false);
  });

  it('keeps a pair recorded after a wall-clock step forward when the clock steps back again', () => {
    // A forward step before the recording and a step back after it: a rotation timed from the
    // generation's start alone would drop the pair while its `created` is still in the window.
    const clocks = { wallMs: 0, monotonicMs: 0 };
    const cache = new NonceCache(1000, { clocks: { wall: () => clocks.wallMs, monotonic: () => clocks.monotonicMs } });
    clocks.monotonicMs = 500;
    clocks.wallMs = 1900; // stepped forward
    cache.record('key', 'n');
    clocks.monotonicMs = 2000;
    clocks.wallMs = 2000; // stepped back: only 100 ms past the recording on the wall clock
    expect(cache.has('key', 'n')).toBe(true);
    clocks.monotonicMs = 2899;
    clocks.wallMs = 2899;
    expect(cache.has('key', 'n')).toBe(true); // 999 ms on the wall clock
    clocks.monotonicMs = 5000;
    clocks.wallMs = 5000;
    expect(cache.has('key', 'n')).toBe(false);
  });

  it('reports full at maxEntries without evicting, and frees up once pairs expire', () => {
    let now = 0;
    const cache = new NonceCache(1000, { now: () => now, maxEntries: 2, maxEntriesPerSource: 2 });
    cache.record('key', 'a');
    expect(cache.admits('')).toBe('ok');
    cache.record('key', 'b');
    expect(cache.admits('')).toBe('full');
    expect(cache.has('key', 'a')).toBe(true);
    expect(cache.has('key', 'b')).toBe(true);
    now = 3000; // both expired on both clocks
    expect(cache.admits('')).toBe('ok');
  });

  it('counts pairs per source across both generations and frees the share once they expire', () => {
    let now = 0;
    const cache = new NonceCache(1000, { now: () => now, maxEntries: 100, maxEntriesPerSource: 2 });
    now = 500;
    cache.record('key', 'a', 'src');
    now = 1200; // 'a' moves to the previous generation, still within its TTL
    cache.record('key', 'b', 'src');
    expect(cache.admits('src')).toBe('source-full');
    expect(cache.admits('another')).toBe('ok');
    now = 3000; // 'a' (and 'b') expired on both clocks
    expect(cache.admits('src')).toBe('ok');
  });

  it('keeps the last fifth for sources holding fewer than 64 pairs', () => {
    const cache = new NonceCache(60_000, { now: () => 0, maxEntries: 1000, maxEntriesPerSource: 900 });
    for (let i = 0; i < 800; i += 1) cache.record('key', `big${i}`, 'big');
    expect(cache.admits('big')).toBe('source-full'); // a large holder may not use the reserve
    for (let i = 0; i < 63; i += 1) cache.record('key', `small${i}`, 'small');
    expect(cache.admits('small')).toBe('ok'); // 63 held: still a small holder
    cache.record('key', 'small63', 'small');
    expect(cache.admits('small')).toBe('source-full'); // 64 held: no longer
    expect(cache.admits('new')).toBe('ok');
  });

  it('refuses limits below 1, so NaN cannot disable the cap', () => {
    expect(() => new NonceCache(1000, { maxEntries: Number.NaN })).toThrow('at least 1');
    expect(() => new NonceCache(1000, { maxEntries: 100, maxEntriesPerSource: 0 })).toThrow('at least 1');
  });

  it('costs the same per call however large the cache is, also under churn', () => {
    // Scanning the whole cache on each lookup made n lookups over n pairs cost O(n²) (about 2.5e9
    // steps here, many seconds), and deleting expired entries one by one left holes in the Map
    // that later scans walked past again. A steady stream of new pairs and lookups while old ones
    // expire must stay at milliseconds.
    let now = 0;
    const cache = new NonceCache(1000, { now: () => now });
    const n = 50_000;

    const started = performance.now();
    for (let i = 0; i < 4 * n; i++) {
      now = (i * 1000) / n; // four TTLs over the run: every pair expires while new ones arrive
      cache.has('other', `n${i}`);
      cache.record('key', `n${i}`);
    }
    expect(performance.now() - started).toBeLessThan(1000);
    expect(cache.size).toBeLessThanOrEqual(2 * n); // at most two TTLs' worth is kept
  });
});
