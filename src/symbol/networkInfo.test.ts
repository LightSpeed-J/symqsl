import { describe, expect, it, vi } from 'vitest';

vi.mock('./restClient.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./restClient.js')>()),
  getNodeTime: vi.fn(),
  getNetworkProperties: vi.fn(),
}));

const { getNetworkProperties, getNodeTime } = await import('./restClient.js');
const { getDeadlineLimits, getNetworkTimeMs, parseConfigDuration } = await import('./networkInfo.js');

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
