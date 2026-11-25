import { describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ getNetworkParams: vi.fn() }));
vi.mock('../apiClient.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../apiClient.js')>()),
  getNetworkParams: api.getNetworkParams,
}));

const { assertFreshCheck, checkServer, CLI_CHECK_MAX_AGE_MS } = await import('./common.js');
type CheckedServer = Awaited<ReturnType<typeof checkServer>>;

const PARAMS = {
  currencyMosaicId: '1',
  feeMultiplier: '100',
  hashLockAmountXym: 10,
  hashLockDurationBlocks: '5760',
  maxApprovalWindowHours: 47,
  blockGenerationTargetSeconds: 30,
  network: 'testnet',
};

describe('CheckedServer (TODO-066)', () => {
  it('is made only by checkServer, after the network check', async () => {
    api.getNetworkParams.mockResolvedValue(PARAMS);
    const server = await checkServer('http://x', 'testnet');
    expect(() => assertFreshCheck(server)).not.toThrow();
    expect(Object.isFrozen(server)).toBe(true);
    expect(Object.isFrozen(server.params)).toBe(true);
    api.getNetworkParams.mockResolvedValue({ ...PARAMS, network: 'mainnet' });
    await expect(checkServer('http://x', 'testnet')).rejects.toThrow(/mainnet/);
  });

  it('refuses an object that checkServer did not make: a cast, or a copy with a field changed', async () => {
    api.getNetworkParams.mockResolvedValue(PARAMS);
    const server = await checkServer('http://x', 'testnet');
    const forged = { serverUrl: 'http://x', network: 'testnet', params: PARAMS, checkedAtMs: Date.now() } as unknown;
    expect(() => assertFreshCheck(forged as CheckedServer)).toThrow(/not checked/);
    expect(() => assertFreshCheck({ ...server, network: 'mainnet' })).toThrow(/not checked/);
  });

  it('refuses a check older than its limit: 5 minutes for the CLI, or what the caller set (60s for MCP)', async () => {
    api.getNetworkParams.mockResolvedValue(PARAMS);
    const server = await checkServer('http://x', 'testnet');
    expect(() => assertFreshCheck(server, server.checkedAtMs + CLI_CHECK_MAX_AGE_MS)).not.toThrow();
    expect(() => assertFreshCheck(server, server.checkedAtMs + CLI_CHECK_MAX_AGE_MS + 1)).toThrow(/too old/);
    const perCall = await checkServer('http://x', 'testnet', { maxAgeMs: 60_000 });
    expect(() => assertFreshCheck(perCall, perCall.checkedAtMs + 60_000)).not.toThrow();
    expect(() => assertFreshCheck(perCall, perCall.checkedAtMs + 60_001)).toThrow(/too old/);
    for (const maxAgeMs of [Number.NaN, Number.POSITIVE_INFINITY, 0, -1, CLI_CHECK_MAX_AGE_MS + 1]) {
      await expect(checkServer('http://x', 'testnet', { maxAgeMs })).rejects.toThrow(/maxAgeMs/);
    }
  });
});
