import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../symbol/restClient.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../symbol/restClient.js')>()),
  getTransactionStatus: vi.fn(),
  announceTransaction: vi.fn(),
  announcePartialTransaction: vi.fn(),
}));

const { SymbolRestError, announcePartialTransaction, announceTransaction, getTransactionStatus } =
  await import('../symbol/restClient.js');
const { AggregateRelayError, relayQslCard, waitForConfirmation } = await import('./qslService.js');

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

  it('keeps polling through a 5xx from a proxy and a dropped connection (TODO-038)', async () => {
    vi.mocked(getTransactionStatus)
      .mockImplementationOnce(async () => {
        await Promise.resolve();
        throw new SymbolRestError(503, 'service unavailable');
      })
      .mockImplementationOnce(async () => {
        await Promise.resolve();
        throw new TypeError('fetch failed');
      })
      .mockResolvedValueOnce({ group: 'confirmed', hash: HASH });
    await expect(waitForConfirmation(HASH, { intervalMs: 1 })).resolves.toBeUndefined();
    expect(getTransactionStatus).toHaveBeenCalledTimes(3);
  });

  it('still aborts at once on a 4xx other than 404', async () => {
    vi.mocked(getTransactionStatus).mockImplementationOnce(async () => {
      await Promise.resolve();
      throw new SymbolRestError(400, 'bad request');
    });
    await expect(waitForConfirmation(HASH, { intervalMs: 1 })).rejects.toThrow('bad request');
  });
});

describe('relayQslCard after the hash lock confirmed (TODO-036, TODO-038)', () => {
  const input = {
    signedHashLockPayload: '{"payload":"AA"}',
    signedAggregatePayload: '{"payload":"BB"}',
    aggregateTransactionHash: 'B'.repeat(64),
    hashLockTransactionHash: HASH,
  };

  beforeEach(() => {
    vi.mocked(getTransactionStatus).mockReset().mockResolvedValue({ group: 'confirmed', hash: HASH });
    vi.mocked(announceTransaction).mockReset().mockResolvedValue(undefined);
    vi.mocked(announcePartialTransaction).mockReset();
  });

  it('treats a 5xx on the hash lock announce as possibly delivered and goes on polling', async () => {
    vi.mocked(announceTransaction).mockImplementationOnce(async () => {
      await Promise.resolve();
      throw new SymbolRestError(502, 'bad gateway');
    });
    vi.mocked(announcePartialTransaction).mockResolvedValue(undefined);
    await expect(relayQslCard(input, { retryDelayMs: 1 })).resolves.toMatchObject({
      aggregateTransactionHash: input.aggregateTransactionHash,
    });
  });

  it('retries a transient failure of the aggregate announce', async () => {
    vi.mocked(announcePartialTransaction)
      .mockImplementationOnce(async () => {
        await Promise.resolve();
        throw new TypeError('fetch failed');
      })
      .mockResolvedValueOnce(undefined);
    await expect(relayQslCard(input, { retryDelayMs: 1 })).resolves.toBeDefined();
    expect(announcePartialTransaction).toHaveBeenCalledTimes(2);
  });

  it('gives up with an AggregateRelayError that points at resubmitting', async () => {
    vi.mocked(announcePartialTransaction).mockImplementation(async () => {
      await Promise.resolve();
      throw new SymbolRestError(503, 'service unavailable');
    });
    const result = relayQslCard(input, { retryDelayMs: 1 });
    await expect(result).rejects.toBeInstanceOf(AggregateRelayError);
    await expect(relayQslCard(input, { retryDelayMs: 1 })).rejects.toThrow('resubmit');
    expect(announcePartialTransaction).toHaveBeenCalledTimes(6);
  });

  it('does not retry an aggregate the node rejects outright', async () => {
    vi.mocked(announcePartialTransaction).mockImplementation(async () => {
      await Promise.resolve();
      throw new SymbolRestError(409, 'conflict');
    });
    await expect(relayQslCard(input, { retryDelayMs: 1 })).rejects.toBeInstanceOf(AggregateRelayError);
    expect(announcePartialTransaction).toHaveBeenCalledTimes(1);
  });
});
