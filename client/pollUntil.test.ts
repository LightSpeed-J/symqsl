import { describe, expect, it } from 'vitest';
import { pollUntil } from './pollUntil.js';

describe('pollUntil', () => {
  const noSleep = (): Promise<void> => Promise.resolve();

  it('stops at the first success', async () => {
    const answers = [false, false, true, true];
    let calls = 0;
    const ok = await pollUntil(() => Promise.resolve(answers[calls++]), {
      attempts: 4,
      intervalMs: 1,
      sleep: noSleep,
    });
    expect(ok).toBe(true);
    expect(calls).toBe(3);
  });

  it('gives up after the given number of attempts, waiting before each', async () => {
    const waits: number[] = [];
    let calls = 0;
    const ok = await pollUntil(
      () => {
        calls++;
        return Promise.resolve(false);
      },
      {
        attempts: 3,
        intervalMs: 5000,
        sleep: (ms) => {
          waits.push(ms);
          return Promise.resolve();
        },
      },
    );
    expect(ok).toBe(false);
    expect(calls).toBe(3);
    expect(waits).toEqual([5000, 5000, 5000]);
  });

  it('treats a throwing check as not yet, and keeps going', async () => {
    let calls = 0;
    const ok = await pollUntil(
      () => {
        calls++;
        if (calls === 1) return Promise.reject(new Error('429'));
        return Promise.resolve(true);
      },
      { attempts: 3, intervalMs: 1, sleep: noSleep },
    );
    expect(ok).toBe(true);
    expect(calls).toBe(2);
  });

  it('rethrows an error isFatal picks out, ending the wait', async () => {
    let calls = 0;
    const fatal = new Error('busy');
    await expect(
      pollUntil(
        () => {
          calls++;
          return Promise.reject(fatal);
        },
        { attempts: 3, intervalMs: 1, sleep: noSleep, isFatal: (error) => error === fatal },
      ),
    ).rejects.toBe(fatal);
    expect(calls).toBe(1);
  });
});
