import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, type CreateAppOverrides } from '../app.js';
import { SymbolRestError } from '../symbol/restClient.js';

let server: Server | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

function start(overrides: CreateAppOverrides): Promise<string> {
  return new Promise((resolve) => {
    server = createApp({ accountRegistryDbPath: ':memory:', webUiEnabled: false, ...overrides }).listen(0, () => {
      resolve(`http://127.0.0.1:${(server?.address() as AddressInfo).port}`);
    });
  });
}

const HASH = 'AB'.repeat(32);
const ADDRESS = 'TBLB4RTRUFV4KLNKNLLGSHUKMMRFWTWAQJEOEPY';

describe('GET /transactions/:hash/status (TODO-058)', () => {
  it("answers the node's status for a well-formed hash", async () => {
    const getTransactionStatus = vi.fn(() =>
      Promise.resolve({ hash: HASH, group: 'failed' as const, code: 'Failure_Core_Insufficient_Balance' }),
    );
    const baseUrl = await start({ getTransactionStatus });
    const response = await fetch(`${baseUrl}/transactions/${HASH.toLowerCase()}/status`);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      hash: HASH,
      group: 'failed',
      code: 'Failure_Core_Insufficient_Balance',
    });
  });

  it('refuses a malformed hash without asking the node or spending the global budget', async () => {
    const getTransactionStatus = vi.fn();
    const baseUrl = await start({ getTransactionStatus, readsPerMinute: 1 });
    expect((await fetch(`${baseUrl}/transactions/xyz/status`)).status).toBe(400);
    expect(getTransactionStatus).not.toHaveBeenCalled();
    getTransactionStatus.mockResolvedValue({ hash: HASH, group: 'confirmed' });
    expect((await fetch(`${baseUrl}/transactions/${HASH}/status`)).status).toBe(200);
  });

  it("passes on the node's 404 for an unknown hash", async () => {
    const baseUrl = await start({
      getTransactionStatus: () => Promise.reject(new SymbolRestError(404, 'not found')),
    });
    const response = await fetch(`${baseUrl}/transactions/${HASH}/status`);
    expect(response.status).toBe(404);
    // A fixed message, not the node's text.
    await expect(response.json()).resolves.toEqual({ error: 'the node does not know this transaction (yet)' });
  });

  it("does not pass on the node's error text for other failures", async () => {
    const baseUrl = await start({
      getTransactionStatus: () => Promise.reject(new SymbolRestError(500, 'Symbol REST GET /x failed (500): secret')),
    });
    const response = await fetch(`${baseUrl}/transactions/${HASH}/status`);
    expect(response.status).toBe(502);
    expect(JSON.stringify(await response.json())).not.toContain('secret');
  });

  it('shares the per-source read budget', async () => {
    const baseUrl = await start({
      readsPerIpPerMinute: 1,
      getTransactionStatus: () => Promise.resolve({ hash: HASH, group: 'confirmed' as const }),
    });
    expect((await fetch(`${baseUrl}/transactions/${HASH}/status`)).status).toBe(200);
    expect((await fetch(`${baseUrl}/balances/${ADDRESS}`)).status).toBe(429);
  });
});

describe('GET /balances/:address (TODO-058)', () => {
  it('answers the currency balance for a base32 or hex address', async () => {
    const getCurrencyBalance = vi.fn((address: string) =>
      Promise.resolve({ address, currencyMosaicId: '72C0212E67A08BCE', amount: '12500000' }),
    );
    const baseUrl = await start({ getCurrencyBalance });
    const response = await fetch(`${baseUrl}/balances/${ADDRESS}`);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ amount: '12500000' });
    expect((await fetch(`${baseUrl}/balances/${'98'.repeat(24)}`)).status).toBe(200);
  });

  it('refuses something that is not an address', async () => {
    const getCurrencyBalance = vi.fn();
    const baseUrl = await start({ getCurrencyBalance });
    expect((await fetch(`${baseUrl}/balances/not-an-address`)).status).toBe(400);
    expect(getCurrencyBalance).not.toHaveBeenCalled();
  });
});

describe('GET /balances/:address budget', () => {
  it('does not spend the global budget on a malformed address', async () => {
    const getCurrencyBalance = vi.fn((address: string) =>
      Promise.resolve({ address, currencyMosaicId: '72C0212E67A08BCE', amount: '0' }),
    );
    const baseUrl = await start({ getCurrencyBalance, readsPerMinute: 1 });
    expect((await fetch(`${baseUrl}/balances/not-an-address`)).status).toBe(400);
    expect((await fetch(`${baseUrl}/balances/${ADDRESS}`)).status).toBe(200);
  });
});

describe('server-wide read budget shared fairly (TODO-062)', () => {
  it('still serves a newcomer after a few sources have used up the shared part', async () => {
    const baseUrl = await start({
      trustProxy: 1,
      readsPerIpPerMinute: 100,
      readsPerMinute: 20,
      getTransactionStatus: () => Promise.resolve({ hash: HASH, group: 'confirmed' as const }),
    });
    const from = (ip: string) =>
      fetch(`${baseUrl}/transactions/${HASH}/status`, { headers: { 'X-Forwarded-For': ip } }).then((r) => r.status);
    // Two sources hammer the server: they get the first-come half, then 429.
    const attacker = [];
    for (let i = 0; i < 30; i++) attacker.push(await from(`198.51.100.${i % 2}`));
    expect(attacker.filter((status) => status === 200)).toHaveLength(10);
    // Someone new still gets through, from the reserve.
    expect(await from('203.0.113.9')).toBe(200);
  });
});
