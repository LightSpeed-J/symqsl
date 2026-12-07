import { describe, expect, it, vi } from 'vitest';

vi.mock('./restClient.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./restClient.js')>()),
  getNodeTime: vi.fn(),
  getNetworkProperties: vi.fn(),
}));

const { getNetworkProperties, getNodeTime } = await import('./restClient.js');
const { getDeadlineLimits, getMaxMessageSize, getNetworkTimeMs, parseConfigDuration } =
  await import('./networkInfo.js');

describe('parseConfigDuration', () => {
  it('parses catapult config durations', () => {
    expect(parseConfigDuration('48h', 'x')).toBe(172_800_000n);
    expect(parseConfigDuration('2d', 'x')).toBe(172_800_000n);
    expect(parseConfigDuration('30s', 'x')).toBe(30_000n);
    expect(parseConfigDuration("1'000ms", 'x')).toBe(1_000n);
  });

  it('fails closed on a missing or malformed value', () => {
    expect(() => parseConfigDuration(undefined, 'plugins.aggregate.maxBondedTransactionLifetime')).toThrow(
      'plugins.aggregate.maxBondedTransactionLifetime',
    );
    expect(() => parseConfigDuration('48 hours', 'x')).toThrow('malformed');
  });
});

describe('getNetworkTimeMs', () => {
  it('reads the node send timestamp', async () => {
    vi.mocked(getNodeTime).mockResolvedValue({ communicationTimestamps: { sendTimestamp: '123456789' } });
    await expect(getNetworkTimeMs()).resolves.toBe(123456789n);
  });

  it('fails closed when the timestamp is missing or malformed', async () => {
    vi.mocked(getNodeTime).mockResolvedValue({ communicationTimestamps: { sendTimestamp: '-1' } });
    await expect(getNetworkTimeMs()).rejects.toThrow('malformed');
    vi.mocked(getNodeTime).mockResolvedValue({});
    await expect(getNetworkTimeMs()).rejects.toThrow('missing or malformed');
  });
});

describe('getDeadlineLimits', () => {
  it('fails closed when a limit is missing, then reads all three from /network/properties', async () => {
    vi.mocked(getNetworkProperties).mockResolvedValueOnce({ chain: { currencyMosaicId: '0x1' } });
    await expect(getDeadlineLimits()).rejects.toThrow('chain.maxTransactionLifetime');
    vi.mocked(getNetworkProperties).mockResolvedValueOnce({
      chain: { currencyMosaicId: '0x1', maxTransactionLifetime: '24h', blockGenerationTargetTime: '30s' },
      plugins: { aggregate: { maxBondedTransactionLifetime: '48h' } },
    });
    await expect(getDeadlineLimits()).resolves.toEqual({
      maxTransactionLifetimeMs: 86_400_000n,
      maxBondedTransactionLifetimeMs: 172_800_000n,
      blockGenerationTargetMs: 30_000n,
    });
  });
});

describe('getDeadlineLimits cache', () => {
  it('re-reads once an hour passes on either clock, or the wall clock goes back, and not before', async () => {
    vi.resetModules();
    const fresh = await import('./networkInfo.js');
    let monotonic = 1_000;
    let wall = Date.parse('2026-12-08T00:00:00Z');
    const perf = vi.spyOn(performance, 'now').mockImplementation(() => monotonic);
    const dateNow = vi.spyOn(Date, 'now').mockImplementation(() => wall);
    const lifetime = async () => (await fresh.getDeadlineLimits()).maxTransactionLifetimeMs / 3_600_000n;
    let served = 0;
    vi.mocked(getNetworkProperties).mockImplementation(async () => {
      served += 1;
      await Promise.resolve();
      return {
        chain: { currencyMosaicId: '0x1', maxTransactionLifetime: `${served}h`, blockGenerationTargetTime: '30s' },
        plugins: { aggregate: { maxBondedTransactionLifetime: '48h' } },
      };
    });
    try {
      expect(await lifetime()).toBe(1n);
      monotonic += 3_540_000; // 59 minutes on both clocks: still cached
      wall += 3_540_000;
      expect(await lifetime()).toBe(1n);
      monotonic += 60_000; // an hour on the monotonic clock only (the wall clock lags behind it)
      expect(await lifetime()).toBe(2n);
      wall += 3_600_000; // an hour on the wall clock only (the host was suspended)
      expect(await lifetime()).toBe(3n);
      wall -= 1_000; // the wall clock goes back a second
      expect(await lifetime()).toBe(4n);
      expect(served).toBe(4);
    } finally {
      perf.mockRestore();
      dateNow.mockRestore();
      vi.mocked(getNetworkProperties).mockReset();
    }
  });
});

describe('getMaxMessageSize (TODO-037)', () => {
  it('fails closed on a malformed value, then reads plugins.transfer.maxMessageSize', async () => {
    const base = { chain: { currencyMosaicId: '0x1' } };
    vi.mocked(getNetworkProperties).mockResolvedValue({ ...base, plugins: { transfer: { maxMessageSize: '1 KB' } } });
    await expect(getMaxMessageSize()).rejects.toThrow('malformed plugins.transfer.maxMessageSize');
    vi.mocked(getNetworkProperties).mockResolvedValue({ ...base, plugins: { transfer: { maxMessageSize: "1'024" } } });
    await expect(getMaxMessageSize()).resolves.toBe(1024);
  });

  it("falls back to Symbol's default when the node omits it", async () => {
    vi.resetModules();
    const fresh = await import('./networkInfo.js');
    vi.mocked(getNetworkProperties).mockResolvedValue({ chain: { currencyMosaicId: '0x1' } });
    await expect(fresh.getMaxMessageSize()).resolves.toBe(fresh.DEFAULT_MAX_MESSAGE_SIZE);
  });
});

describe('getNetworkIdentifier', () => {
  it('fails closed on an unknown identifier, then maps the catapult names', async () => {
    vi.resetModules();
    const fresh = await import('./networkInfo.js');
    vi.mocked(getNetworkProperties).mockResolvedValue({
      chain: { currencyMosaicId: '0x1' },
      network: { identifier: 'privatenet' },
    });
    await expect(fresh.getNetworkIdentifier()).rejects.toThrow('unknown network.identifier');
    // The node's value is not quoted back (TODO-090): it would reach API clients and the log.
    await expect(fresh.getNetworkIdentifier()).rejects.not.toThrow('privatenet');
    vi.mocked(getNetworkProperties).mockResolvedValue({
      chain: { currencyMosaicId: '0x1' },
      network: { identifier: 'public' },
    });
    await expect(fresh.getNetworkIdentifier()).resolves.toBe('mainnet');
  });

  it('reads testnet', async () => {
    vi.resetModules();
    const fresh = await import('./networkInfo.js');
    vi.mocked(getNetworkProperties).mockResolvedValue({
      chain: { currencyMosaicId: '0x1' },
      network: { identifier: 'testnet' },
    });
    await expect(fresh.getNetworkIdentifier()).resolves.toBe('testnet');
  });
});
