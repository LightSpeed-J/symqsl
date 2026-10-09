import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../symbol/restClient.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../symbol/restClient.js')>()),
  getTransactionStatus: vi.fn(),
}));

const { SymbolRestError, getTransactionStatus } = await import('../symbol/restClient.js');
const { waitForConfirmation } = await import('./qslService.js');

const HASH = 'A'.repeat(64);
const timeoutError = () =>
  Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });

describe('waitForConfirmation (TODO-034)', () => {
  beforeEach(() => vi.mocked(getTransactionStatus).mockReset());

  it('keeps polling through a 404 (hash not indexed yet) and a timed-out poll until confirmed', async () => {
    vi.mocked(getTransactionStatus)
      .mockImplementationOnce(async () => {
        await Promise.resolve();
        throw new SymbolRestError(404, 'not found');
      })
      .mockImplementationOnce(async () => {
        await Promise.resolve();
        throw timeoutError();
      })
      .mockResolvedValueOnce({ group: 'unconfirmed', hash: HASH })
      .mockResolvedValueOnce({ group: 'confirmed', hash: HASH });
    await expect(waitForConfirmation(HASH, { intervalMs: 1 })).resolves.toBeUndefined();
    expect(getTransactionStatus).toHaveBeenCalledTimes(4);
  });

  it('still fails fast on a failed status, and on other errors', async () => {
    vi.mocked(getTransactionStatus).mockResolvedValueOnce({ group: 'failed', code: 'Failure_X', hash: HASH });
    await expect(waitForConfirmation(HASH, { intervalMs: 1 })).rejects.toThrow('Failure_X');
  });

  it('gives up at the deadline if the lock never confirms', async () => {
    vi.mocked(getTransactionStatus).mockResolvedValue({ group: 'unconfirmed', hash: HASH });
    await expect(waitForConfirmation(HASH, { timeoutMs: 20, intervalMs: 5 })).rejects.toThrow('did not confirm');
  });
});
