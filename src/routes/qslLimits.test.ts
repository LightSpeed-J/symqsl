import { createPublicKey, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Every Symbol node call is stubbed: these tests must never reach a real node.
vi.mock('../symbol/restClient.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../symbol/restClient.js')>();
  const unreachable = () => vi.fn(() => Promise.reject(new original.SymbolRestError('stubbed node', 503)));
  return {
    ...original,
    announceTransaction: unreachable(),
    announcePartialTransaction: unreachable(),
    announceCosignature: vi.fn(() => Promise.resolve()),
    getTransactionStatus: unreachable(),
    getConfirmedTransaction: unreachable(),
    listPartialTransactions: unreachable(),
    getPartialTransaction: unreachable(),
    getNodeTime: unreachable(),
    getTransactionFees: unreachable(),
    getNetworkProperties: unreachable(),
    listAccountMetadata: unreachable(),
    getAccountInfo: unreachable(),
  };
});

const { announceCosignature } = await import('../symbol/restClient.js');
const { getFacade } = await import('../../client/facade.js');
const { accountFromPrivateKey, buildQslApprovalCosignature } = await import('../../client/transactionBuilder.js');
const { createApp } = await import('../app.js');

/** A genuine detached cosignature over `parentHash` (an Ed25519 signature over its 32 bytes). */
function buildCosignature(parentHash: string) {
  const { privateKey } = generateKeyPairSync('ed25519');
  return {
    version: '0',
    signerPublicKey: createPublicKey(privateKey).export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex'),
    signature: cryptoSign(null, Buffer.from(parentHash, 'hex'), privateKey).toString('hex'),
    parentHash,
  };
}

describe('route limits that need a (stubbed) node (G6 review 2026-11-15)', () => {
  let close: (() => Promise<void>) | undefined;

  afterEach(async () => {
    await close?.();
    close = undefined;
    vi.mocked(announceCosignature).mockClear();
  });

  async function start(overrides: Parameters<typeof createApp>[0]): Promise<string> {
    const server = createApp({ accountRegistryDbPath: ':memory:', ...overrides }).listen(0);
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    close = () => new Promise<void>((resolve) => server.close(() => resolve()));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  const approve = (baseUrl: string, hash: string, cosignature: unknown) =>
    fetch(`${baseUrl}/qsl/${hash}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cosignature }),
    });

  it('refuses a cosignature that does not verify, without spending the approvals budget or asking the node', async () => {
    const hash = 'C'.repeat(64);
    const baseUrl = await start({ qslApprovalsPerMinute: 1 });
    const bad = { ...buildCosignature(hash), signature: 'b'.repeat(128) };
    const refused = await approve(baseUrl, hash, bad);
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toContain('does not verify');
    expect((await approve(baseUrl, hash, bad)).status).toBe(400);
    expect(announceCosignature).not.toHaveBeenCalled();

    expect((await approve(baseUrl, hash, buildCosignature(hash))).status).toBe(202);
    expect((await approve(baseUrl, hash, buildCosignature(hash))).status).toBe(429);
    expect(announceCosignature).toHaveBeenCalledTimes(1);
  });

  it('accepts the cosignature the real CLI builds with symbol-sdk (detached, over the 32-byte hash)', async () => {
    const hash = 'F'.repeat(64);
    const baseUrl = await start({});
    const cosigner = accountFromPrivateKey(getFacade(), '4'.repeat(64));
    const cosignature = buildQslApprovalCosignature({
      cosignerKeyPair: cosigner.keyPair,
      aggregateTransactionHash: hash,
    });
    expect((await approve(baseUrl, hash, cosignature)).status).toBe(202);
    expect(announceCosignature).toHaveBeenCalledTimes(1);
  });

  it('relays only the four cosignature fields', async () => {
    const hash = 'D'.repeat(64);
    const baseUrl = await start({});
    const cosignature = buildCosignature(hash);
    expect((await approve(baseUrl, hash, { ...cosignature, extra: 'x' })).status).toBe(202);
    expect(announceCosignature).toHaveBeenCalledWith(cosignature);
  });

  it('also bounds the same reads process-wide', async () => {
    const baseUrl = await start({ readsPerMinute: 1 });
    const first = await fetch(`${baseUrl}/network/params`);
    const second = await fetch(`${baseUrl}/qsl/${'E'.repeat(64)}`);
    expect(first.status).not.toBe(429);
    expect(second.status).toBe(429);
  });

  it('limits the unauthenticated single reads per source IP', async () => {
    const baseUrl = await start({ readsPerIpPerMinute: 2 });
    const statuses = [];
    for (const path of ['/network/params', `/qsl/${'E'.repeat(64)}`, `/qsl/${'E'.repeat(64)}/pending`]) {
      statuses.push((await fetch(`${baseUrl}${path}`)).status);
    }
    expect(statuses.slice(0, 2)).not.toContain(429);
    expect(statuses[2]).toBe(429);
  });
});
