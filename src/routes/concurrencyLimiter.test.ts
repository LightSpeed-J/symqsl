import { describe, expect, it } from 'vitest';
import { ConcurrencyLimiter } from './concurrencyLimiter.js';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

describe('ConcurrencyLimiter', () => {
  it('refuses to start an operation once the total limit is reached, and frees the slot when one settles', async () => {
    const limiter = new ConcurrencyLimiter(1, 1);
    const first = deferred();
    const running = limiter.tryRun('a', () => first.promise.then(() => 'first'));
    expect(limiter.size()).toBe(1);

    let secondRan = false;
    await expect(limiter.tryRun('b', () => Promise.resolve((secondRan = true)))).resolves.toBeUndefined();
    expect(secondRan).toBe(false);

    first.resolve();
    await expect(running).resolves.toEqual({ value: 'first' });
    expect(limiter.size()).toBe(0);
    await expect(limiter.tryRun('b', () => Promise.resolve('third'))).resolves.toEqual({ value: 'third' });
  });

  it('caps a single key below the total, leaving slots for other keys', async () => {
    const limiter = new ConcurrencyLimiter(10, 2);
    const hold = deferred();
    const a1 = limiter.tryRun('a', () => hold.promise);
    const a2 = limiter.tryRun('a', () => hold.promise);
    await expect(limiter.tryRun('a', () => Promise.resolve('a3'))).resolves.toBeUndefined();
    expect(limiter.size('a')).toBe(2);
    await expect(limiter.tryRun('b', () => Promise.resolve('b1'))).resolves.toEqual({ value: 'b1' });

    hold.resolve();
    await Promise.all([a1, a2]);
    expect(limiter.size('a')).toBe(0);
    expect(limiter.size()).toBe(0);
  });

  it('frees the slot when the operation throws', async () => {
    const limiter = new ConcurrencyLimiter(1, 1);
    await expect(limiter.tryRun('a', () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(limiter.size()).toBe(0);
    expect(limiter.size('a')).toBe(0);
  });
});
