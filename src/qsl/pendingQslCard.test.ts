import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../symbol/restClient.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../symbol/restClient.js')>()),
  getPartialTransaction: vi.fn(),
}));

const { getPartialTransaction } = await import('../symbol/restClient.js');
const { NotAQslCardError, getPendingQslCard } = await import('./qslService.js');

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
