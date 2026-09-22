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

  it('evicts entries once their TTL has elapsed', () => {
    let now = 0;
    const cache = new NonceCache(1000, () => now);

    expect(cache.checkAndRecord('key1', 'nonceA')).toBe(true);
    expect(cache.size).toBe(1);

    now = 1001;
    expect(cache.size).toBe(0);
    expect(cache.checkAndRecord('key1', 'nonceA')).toBe(true); // no longer a replay
  });
});
