import type { AddressInfo } from 'node:net';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../symbol/restClient.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../symbol/restClient.js')>()),
  getPartialTransaction: vi.fn(),
}));

const { getPartialTransaction } = await import('../symbol/restClient.js');
const { NotAQslCardError, getPendingQslCard } = await import('./qslService.js');
const { createApp } = await import('../app.js');

const HASH = 'a'.repeat(64);

/** Mirrors the Symbol REST gateway's `/transactions/partial/:hash` JSON for a QSL aggregate. */
function partialFixture(embedded: { transaction: Record<string, unknown> }[]) {
  return {
    meta: { hash: HASH.toUpperCase() },
    transaction: {
      signerPublicKey: 'b'.repeat(64),
      signature: 'c'.repeat(128),
      maxFee: '48000',
      deadline: '123456789',
      transactions: embedded,
    },
  };
}

describe('getPendingQslCard', () => {
  beforeEach(() => vi.mocked(getPartialTransaction).mockReset());

  it('reshapes a two-transfer pending aggregate into the fields the approving CLI checks', async () => {
    vi.mocked(getPartialTransaction).mockResolvedValue(
      partialFixture([{ transaction: { message: '007b7d' } }, { transaction: {} }]),
    );
    await expect(getPendingQslCard(HASH)).resolves.toEqual({
      aggregateTransactionHash: HASH.toUpperCase(),
      signerPublicKey: 'B'.repeat(64),
      signature: 'C'.repeat(128),
      maxFee: '48000',
      deadline: '123456789',
      message: '007B7D',
    });
  });

  it('answers NotAQslCardError (409) for any other shape, e.g. a third embedded transaction', async () => {
    vi.mocked(getPartialTransaction).mockResolvedValue(
      partialFixture([{ transaction: { message: '007b7d' } }, { transaction: {} }, { transaction: {} }]),
    );
    await expect(getPendingQslCard(HASH)).rejects.toBeInstanceOf(NotAQslCardError);
  });

  it('rejects a malformed node response instead of passing it on', async () => {
    const fixture = partialFixture([{ transaction: { message: '007b7d' } }, { transaction: {} }]);
    fixture.transaction.maxFee = '-1';
    vi.mocked(getPartialTransaction).mockResolvedValue(fixture);
    await expect(getPendingQslCard(HASH)).rejects.toThrow('malformed maxFee');
  });
});

describe('GET /qsl/:hash/pending (route)', () => {
  beforeEach(() => vi.mocked(getPartialTransaction).mockReset());

  async function get(path: string): Promise<Response> {
    const server = createApp({ accountRegistryDbPath: ':memory:' }).listen(0);
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    try {
      const { port } = server.address() as AddressInfo;
      return await fetch(`http://127.0.0.1:${port}${path}`);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  it('answers 400 for a malformed hash, without asking the node', async () => {
    expect((await get('/qsl/not-a-hash/pending')).status).toBe(400);
    expect(getPartialTransaction).not.toHaveBeenCalled();
  });

  it('answers 409 when the pending aggregate is not shaped like a QSL card', async () => {
    vi.mocked(getPartialTransaction).mockResolvedValue(
      partialFixture([{ transaction: { message: '007b7d' } }, { transaction: { message: '007b7d' } }]),
    );
    expect((await get(`/qsl/${HASH}/pending`)).status).toBe(409);
  });

  it('answers 200 with the reshaped fields', async () => {
    vi.mocked(getPartialTransaction).mockResolvedValue(
      partialFixture([{ transaction: { message: '007b7d' } }, { transaction: {} }]),
    );
    const res = await get(`/qsl/${HASH}/pending`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { message: string }).message).toBe('007B7D');
  });
});
