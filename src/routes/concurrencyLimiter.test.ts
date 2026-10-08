import { describe, expect, it } from 'vitest';
import { ConcurrencyLimiter } from './concurrencyLimiter.js';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

describe('ConcurrencyLimiter', () => {
  it('refuses to start an operation once the limit is reached, and frees the slot when one settles', async () => {
    const limiter = new ConcurrencyLimiter(1);
    const first = deferred();
    const running = limiter.tryRun(() => first.promise.then(() => 'first'));
    expect(limiter.size).toBe(1);

    let secondRan = false;
    await expect(limiter.tryRun(() => Promise.resolve((secondRan = true)))).resolves.toBeUndefined();
    expect(secondRan).toBe(false);

    first.resolve();
    await expect(running).resolves.toEqual({ value: 'first' });
    expect(limiter.size).toBe(0);
    await expect(limiter.tryRun(() => Promise.resolve('third'))).resolves.toEqual({ value: 'third' });
  });

  it('frees the slot when the operation throws', async () => {
    const limiter = new ConcurrencyLimiter(1);
    await expect(limiter.tryRun(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(limiter.size).toBe(0);
  });
});
