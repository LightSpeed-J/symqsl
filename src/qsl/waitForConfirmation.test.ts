import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../symbol/restClient.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../symbol/restClient.js')>()),
  getTransactionStatus: vi.fn(),
  getNetworkProperties: vi.fn(),
  getNodeTime: vi.fn(),
  getTransactionFees: vi.fn(),
  announceTransaction: vi.fn(),
  announcePartialTransaction: vi.fn(),
}));

const {
  SymbolRestError,
  announcePartialTransaction,
  announceTransaction,
  getNetworkProperties,
  getNodeTime,
  getTransactionFees,
  getTransactionStatus,
} = await import('../symbol/restClient.js');
const { AggregateRelayError, currentSubmissionContext, relayQslCard, waitForConfirmation } =
  await import('./qslService.js');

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

  it("passes on a failure code only in the node's code form (TODO-090)", async () => {
    vi.mocked(getTransactionStatus).mockResolvedValueOnce({
      group: 'failed',
      code: 'x\n\u001b[31mre-run create',
      hash: HASH,
    });
    await expect(waitForConfirmation(HASH, { intervalMs: 1 })).rejects.toThrow('unknown error');
  });

  it('treats a node 401/407 passed on as 502 as a refusal, not a transient failure (TODO-090)', async () => {
    vi.mocked(getTransactionStatus).mockImplementationOnce(async () => {
      await Promise.resolve();
      throw new SymbolRestError(502, 'the Symbol node answered HTTP 407', undefined, 407);
    });
    await expect(waitForConfirmation(HASH, { intervalMs: 1 })).rejects.toThrow('HTTP 407');
    expect(getTransactionStatus).toHaveBeenCalledTimes(1);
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

  it('measures the wait on the monotonic clock, so a wall clock stepped forward does not end it early', async () => {
    let wall = Date.parse('2026-12-08T00:00:00Z');
    const dateNow = vi.spyOn(Date, 'now').mockImplementation(() => wall);
    vi.mocked(getTransactionStatus)
      .mockImplementationOnce(async () => {
        wall += 86_400_000; // the wall clock steps forward a day during the first poll
        await Promise.resolve();
        return { group: 'unconfirmed', hash: HASH };
      })
      .mockResolvedValueOnce({ group: 'confirmed', hash: HASH });
    try {
      await expect(waitForConfirmation(HASH, { timeoutMs: 5_000, intervalMs: 1 })).resolves.toBeUndefined();
    } finally {
      dateNow.mockRestore();
    }
    expect(getTransactionStatus).toHaveBeenCalledTimes(2);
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

  it('treats a 429 on the hash lock announce as possibly delivered, and retries a 429 on the aggregate announce', async () => {
    vi.mocked(announceTransaction).mockImplementationOnce(async () => {
      await Promise.resolve();
      throw new SymbolRestError(429, 'too many requests');
    });
    vi.mocked(announcePartialTransaction)
      .mockImplementationOnce(async () => {
        await Promise.resolve();
        throw new SymbolRestError(429, 'too many requests');
      })
      .mockResolvedValueOnce(undefined);
    await expect(relayQslCard(input, { retryDelayMs: 1 })).resolves.toBeDefined();
    expect(announcePartialTransaction).toHaveBeenCalledTimes(2);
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

  it('turns a non-transient 4xx while polling the lock into a 502 that still points at resubmitting', async () => {
    vi.mocked(getTransactionStatus)
      .mockReset()
      .mockImplementation(async () => {
        await Promise.resolve();
        throw new SymbolRestError(403, 'forbidden');
      });
    const result = relayQslCard(input, { retryDelayMs: 1 });
    await expect(result).rejects.toBeInstanceOf(AggregateRelayError);
    await expect(relayQslCard(input, { retryDelayMs: 1 })).rejects.toThrow('once it confirms, resubmit');
    expect(announcePartialTransaction).not.toHaveBeenCalled();
  });

  it('lets a confirmed record win over a failed status recorded meanwhile (e.g. a re-announce by another server)', async () => {
    vi.mocked(getTransactionStatus)
      .mockReset()
      .mockResolvedValueOnce({ group: 'failed', code: 'Failure_Core_Past_Deadline', hash: HASH })
      .mockResolvedValueOnce({ group: 'confirmed', hash: HASH });
    vi.mocked(announcePartialTransaction).mockResolvedValue(undefined);
    await expect(relayQslCard(input, { retryDelayMs: 1 })).resolves.toBeDefined();
    expect(announcePartialTransaction).toHaveBeenCalledTimes(1);
  });

  it('reports a failed hash lock as nothing locked', async () => {
    vi.mocked(getTransactionStatus)
      .mockReset()
      .mockResolvedValue({ group: 'failed', code: 'Failure_Core_Insufficient_Balance', hash: HASH });
    await expect(relayQslCard(input, { retryDelayMs: 1 })).rejects.toThrow('nothing was locked');
  });

  it('treats a 429 from throttling as transient', async () => {
    vi.mocked(getTransactionStatus)
      .mockReset()
      .mockImplementationOnce(async () => {
        await Promise.resolve();
        throw new SymbolRestError(429, 'too many requests');
      })
      .mockResolvedValue({ group: 'confirmed', hash: HASH });
    vi.mocked(announcePartialTransaction).mockResolvedValue(undefined);
    await expect(waitForConfirmation(HASH, { intervalMs: 1 })).resolves.toBeUndefined();
  });

  it('on a resubmission with a confirmed lock, neither re-announces the lock nor waits for it', async () => {
    vi.mocked(announcePartialTransaction).mockResolvedValue(undefined);
    await expect(relayQslCard(input, { retryDelayMs: 1, hashLockConfirmed: true })).resolves.toBeDefined();
    expect(announceTransaction).not.toHaveBeenCalled();
    expect(getTransactionStatus).not.toHaveBeenCalled();
    expect(announcePartialTransaction).toHaveBeenCalledTimes(1);
  });

  it('does not retry an aggregate the node rejects outright', async () => {
    vi.mocked(announcePartialTransaction).mockImplementation(async () => {
      await Promise.resolve();
      throw new SymbolRestError(409, 'conflict');
    });
    await expect(relayQslCard(input, { retryDelayMs: 1 })).rejects.toThrow('unlikely to help');
    expect(announcePartialTransaction).toHaveBeenCalledTimes(1);
  });
});

describe('currentSubmissionContext: telling a resubmission from a first submission (TODO-036)', () => {
  const input = {
    signedHashLockPayload: '{"payload":"AA"}',
    signedAggregatePayload: '{"payload":"BB"}',
    aggregateTransactionHash: 'B'.repeat(64),
    hashLockTransactionHash: HASH,
  };

  beforeEach(() => {
    vi.mocked(getNetworkProperties).mockResolvedValue({
      network: { identifier: 'testnet', generationHashSeed: 'C'.repeat(64) },
      chain: {
        currencyMosaicId: "0x72C0'212E'67A0'8BCE",
        maxTransactionLifetime: '24h',
        blockGenerationTargetTime: '30s',
      },
      plugins: { aggregate: { maxBondedTransactionLifetime: '48h' } },
    });
    vi.mocked(getNodeTime).mockResolvedValue({ communicationTimestamps: { sendTimestamp: '1000' } });
    vi.mocked(getTransactionFees).mockResolvedValue({ averageFeeMultiplier: 100, minFeeMultiplier: 100 } as never);
    vi.mocked(getTransactionStatus).mockReset();
  });

  it('marks a lock the node reports confirmed', async () => {
    vi.mocked(getTransactionStatus).mockResolvedValue({ group: 'confirmed', hash: HASH });
    await expect(currentSubmissionContext(input)).resolves.toMatchObject({
      hashLockConfirmed: true,
      network: 'testnet',
      maxMessageSize: 1024,
    });
  });

  it('treats an unknown lock (404) or an unconfirmed one as a first submission', async () => {
    vi.mocked(getTransactionStatus).mockImplementationOnce(async () => {
      await Promise.resolve();
      throw new SymbolRestError(404, 'not found');
    });
    await expect(currentSubmissionContext(input)).resolves.toMatchObject({ hashLockConfirmed: false });
    vi.mocked(getTransactionStatus).mockResolvedValueOnce({ group: 'unconfirmed', hash: HASH });
    await expect(currentSubmissionContext(input)).resolves.toMatchObject({ hashLockConfirmed: false });
  });

  it('fails on any other error rather than guessing', async () => {
    vi.mocked(getTransactionStatus).mockImplementationOnce(async () => {
      await Promise.resolve();
      throw new SymbolRestError(500, 'boom');
    });
    await expect(currentSubmissionContext(input)).rejects.toThrow('boom');
  });
});
