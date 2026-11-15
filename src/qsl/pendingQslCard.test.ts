import type { AddressInfo } from 'node:net';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../symbol/restClient.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../symbol/restClient.js')>()),
  getPartialTransaction: vi.fn(),
  listPartialTransactions: vi.fn(),
}));

const { getPartialTransaction, listPartialTransactions } = await import('../symbol/restClient.js');
const { NotAQslCardError, getPendingQslCard, listPendingQslCards } = await import('./qslService.js');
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

const ADDRESS = 'T' + 'A'.repeat(38);

describe('listPendingQslCards / GET /qsl/pending (TODO-040)', () => {
  beforeEach(() => {
    vi.mocked(getPartialTransaction).mockReset();
    vi.mocked(listPartialTransactions).mockReset();
  });

  it('returns the QSL-shaped pending cards for an address and skips everything else', async () => {
    const qslHash = 'a'.repeat(64);
    const otherHash = 'b'.repeat(64);
    vi.mocked(listPartialTransactions).mockResolvedValue({
      data: [{ meta: { hash: qslHash } }, { meta: { hash: otherHash } }, { meta: { hash: 'not-a-hash' } }],
    });
    vi.mocked(getPartialTransaction).mockImplementation((hash) =>
      Promise.resolve(
        hash.toLowerCase() === qslHash
          ? partialFixture([{ transaction: { message: '007b7d' } }, { transaction: {} }])
          : partialFixture([{ transaction: {} }, { transaction: {} }, { transaction: {} }]),
      ),
    );
    const { cards, truncated } = await listPendingQslCards(ADDRESS);
    expect(cards.map((card) => card.aggregateTransactionHash)).toEqual([qslHash.toUpperCase()]);
    expect(truncated).toBe(false);
    expect(listPartialTransactions).toHaveBeenCalledWith(ADDRESS, 20, 1);
    expect(getPartialTransaction).toHaveBeenCalledTimes(2); // the malformed hash is never fetched
  });

  it('pages through full pages, flags truncation, and skips entries that fail to fetch', async () => {
    const page = (offset: number) => ({
      data: Array.from({ length: 20 }, (_, i) => ({ meta: { hash: (offset + i).toString(16).padStart(64, '0') } })),
    });
    vi.mocked(listPartialTransactions).mockImplementation((_address, _size, pageNumber = 1) =>
      Promise.resolve(page((pageNumber - 1) * 20)),
    );
    let calls = 0;
    vi.mocked(getPartialTransaction).mockImplementation(() => {
      calls += 1;
      return calls === 1
        ? Promise.reject(new Error('timeout'))
        : Promise.resolve(partialFixture([{ transaction: { message: '007b7d' } }, { transaction: {} }]));
    });
    const { cards, truncated } = await listPendingQslCards(ADDRESS);
    expect(listPartialTransactions).toHaveBeenCalledTimes(3);
    expect(cards).toHaveLength(59); // 3 full pages, one entry failed
    expect(truncated).toBe(true);
  });

  it('flags the list as incomplete when a card fails to load, but not for non-QSL or vanished entries', async () => {
    vi.mocked(listPartialTransactions).mockResolvedValue({
      data: [{ meta: { hash: 'a'.repeat(64) } }, { meta: { hash: 'b'.repeat(64) } }],
    });
    vi.mocked(getPartialTransaction).mockResolvedValue(
      partialFixture([{ transaction: {} }, { transaction: {} }, { transaction: {} }]),
    );
    await expect(listPendingQslCards(ADDRESS)).resolves.toEqual({ cards: [], truncated: false });

    vi.mocked(getPartialTransaction).mockImplementation(() => Promise.reject(new Error('timeout')));
    await expect(listPendingQslCards(ADDRESS)).resolves.toEqual({ cards: [], truncated: true });
  });

  async function get(path: string, overrides = {}): Promise<Response[]> {
    const server = createApp({ accountRegistryDbPath: ':memory:', ...overrides }).listen(0);
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    try {
      const { port } = server.address() as AddressInfo;
      return [await fetch(`http://127.0.0.1:${port}${path}`), await fetch(`http://127.0.0.1:${port}${path}`)];
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  it('enforces the process-wide budget across callers', async () => {
    vi.mocked(listPartialTransactions).mockResolvedValue({ data: [] });
    const [first, second] = await get(`/qsl/pending?address=${ADDRESS}`, { pendingListPerMinute: 1 });
    expect(first.status).toBe(200);
    expect(second.status).toBe(429);
  });

  it('answers 503 with Retry-After while the same caller already has a listing in flight', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    vi.mocked(listPartialTransactions).mockImplementation(async () => {
      await held;
      return { data: [] };
    });
    const server = createApp({ accountRegistryDbPath: ':memory:' }).listen(0);
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    try {
      const { port } = server.address() as AddressInfo;
      const url = `http://127.0.0.1:${port}/qsl/pending?address=${ADDRESS}`;
      const first = fetch(url);
      await vi.waitFor(() => expect(listPartialTransactions).toHaveBeenCalled());
      const second = await fetch(url);
      expect(second.status).toBe(503);
      expect(second.headers.get('retry-after')).toBe('10');
      release();
      expect((await first).status).toBe(200);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('spends the process-wide budget only on well-formed addresses (TODO-043)', async () => {
    vi.mocked(listPartialTransactions).mockResolvedValue({ data: [] });
    const server = createApp({ accountRegistryDbPath: ':memory:', pendingListPerMinute: 1 }).listen(0);
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    try {
      const { port } = server.address() as AddressInfo;
      const base = `http://127.0.0.1:${port}/qsl/pending?address=`;
      expect((await fetch(`${base}nope`)).status).toBe(400);
      expect((await fetch(`${base}nope`)).status).toBe(400);
      expect((await fetch(`${base}${ADDRESS}`)).status).toBe(200);
      expect((await fetch(`${base}${ADDRESS}`)).status).toBe(429);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('answers 400 for a malformed address without asking the node', async () => {
    const [res] = await get('/qsl/pending?address=nope');
    expect(res.status).toBe(400);
    expect(listPartialTransactions).not.toHaveBeenCalled();
  });

  it('is not captured by GET /qsl/:hash, and is rate-limited per IP', async () => {
    vi.mocked(listPartialTransactions).mockResolvedValue({ data: [] });
    const [first, second] = await get(`/qsl/pending?address=${ADDRESS.toLowerCase()}`, {
      pendingListPerIpPerMinute: 1,
    });
    // (the process-wide budget is exercised separately below)
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ cards: [], truncated: false });
    expect(second.status).toBe(429);
  });
});
