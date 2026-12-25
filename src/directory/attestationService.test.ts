import { beforeEach, describe, expect, it, vi } from 'vitest';

const rest = vi.hoisted(() => ({ searchConfirmedTransactions: vi.fn(), getConfirmedTransaction: vi.fn() }));
vi.mock('../symbol/restClient.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../symbol/restClient.js')>()),
  searchConfirmedTransactions: rest.searchConfirmedTransactions,
  getConfirmedTransaction: rest.getConfirmedTransaction,
}));
vi.mock('../symbol/networkInfo.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../symbol/networkInfo.js')>()),
  getNetworkIdentifier: () => Promise.resolve('testnet'),
}));

const { lookupAttestations } = await import('./attestationService.js');
const { publicKeyToAddressHex } = await import('../symbol/address.js');

const STATION = '4'.repeat(64);
const ATTESTOR = 'A'.repeat(64);
const stationAddress = publicKeyToAddressHex(STATION, 0x98);
const HASH = 'B'.repeat(64);
const aggregate = {
  meta: { height: '100', timestamp: '1000' },
  transaction: {
    type: 16705,
    signerPublicKey: ATTESTOR,
    signature: 'C'.repeat(128),
    maxFee: '20000',
    deadline: '5000',
    cosignatures: [{ version: '0', signerPublicKey: STATION, signature: 'D'.repeat(128) }],
    transactions: [{ transaction: { value: '007B7D' } }],
  },
};

beforeEach(() => {
  rest.searchConfirmedTransactions.mockReset();
  rest.getConfirmedTransaction.mockReset();
});

describe('lookupAttestations (TODO-023)', () => {
  it("keeps the attestor's metadata written to the station and its revocations, in rebuildable form", async () => {
    rest.searchConfirmedTransactions.mockImplementation((filter: Record<string, string>) =>
      Promise.resolve(
        filter.type === '16708'
          ? {
              data: [
                { meta: { aggregateHash: HASH }, transaction: { targetAddress: stationAddress } },
                { meta: { aggregateHash: 'E'.repeat(64) }, transaction: { targetAddress: '98'.repeat(24) } },
              ],
            }
          : {
              data: [
                {
                  meta: { hash: 'F'.repeat(64), height: '200', timestamp: '2000' },
                  transaction: {
                    signerPublicKey: ATTESTOR,
                    signature: 'C'.repeat(128),
                    maxFee: '1',
                    deadline: '2',
                    message: '007B2274797065223A2273796D71736C2D7265766F6B652D7631227D',
                  },
                },
                { meta: {}, transaction: {} },
              ],
            },
      ),
    );
    rest.getConfirmedTransaction.mockResolvedValue(aggregate);
    const result = await lookupAttestations(STATION, ATTESTOR);
    expect(rest.getConfirmedTransaction).toHaveBeenCalledTimes(1);
    expect(result.attestations).toEqual([
      {
        hash: HASH,
        height: '100',
        timestamp: '1000',
        signerPublicKey: ATTESTOR,
        signature: 'C'.repeat(128),
        maxFee: '20000',
        deadline: '5000',
        value: '007B7D',
        cosignatures: [{ version: '0', signerPublicKey: STATION, signature: 'D'.repeat(128) }],
      },
    ]);
    expect(result.revocations).toHaveLength(1);
    expect(result.attestationsTruncated).toBe(false);
    // The entry without a message is not a revocation at all, so it is skipped, not counted as dropped.
    expect(result.revocationsTruncated).toBe(false);
    // The revocation search names the station by base32 address (the gateway refuses hex).
    const revocationFilter = rest.searchConfirmedTransactions.mock.calls.find(
      ([filter]) => (filter as Record<string, string>).type === '16724',
    )?.[0] as Record<string, string>;
    expect(revocationFilter.recipientAddress).toMatch(/^T[A-Z2-7]{38}$/);
  });

  it('marks the revocations incomplete when an entry claims to be one but is malformed', async () => {
    rest.searchConfirmedTransactions.mockImplementation((filter: Record<string, string>) =>
      Promise.resolve({
        data:
          filter.type === '16708'
            ? []
            : [{ meta: {}, transaction: { message: '007B2274797065223A2273796D71736C2D7265766F6B652D7631227D' } }],
      }),
    );
    expect((await lookupAttestations(STATION, ATTESTOR)).revocationsTruncated).toBe(true);
  });

  it('bounds both searches by toHeight, and only when one is given', async () => {
    rest.searchConfirmedTransactions.mockResolvedValue({ data: [] });
    const bounds = () =>
      rest.searchConfirmedTransactions.mock.calls.map(([filter]) => (filter as Record<string, string>).toHeight);
    await lookupAttestations(STATION, ATTESTOR, '200');
    expect(bounds()).toEqual(['200', '200']);
    rest.searchConfirmedTransactions.mockClear();
    await lookupAttestations(STATION, ATTESTOR);
    expect(bounds()).toEqual([undefined, undefined]);
    rest.searchConfirmedTransactions.mockClear();
    await expect(lookupAttestations(STATION, ATTESTOR, '9223372036854775808')).rejects.toThrow('out of range');
    expect(rest.searchConfirmedTransactions).not.toHaveBeenCalled();
  });

  it('marks the lists incomplete on a full page or a failed fetch', async () => {
    rest.searchConfirmedTransactions.mockImplementation((filter: Record<string, string>) =>
      Promise.resolve({
        data:
          filter.type === '16708'
            ? [{ meta: { aggregateHash: HASH }, transaction: { targetAddress: stationAddress } }]
            : new Array(100).fill({}),
      }),
    );
    rest.getConfirmedTransaction.mockRejectedValue(new Error('down'));
    const result = await lookupAttestations(STATION, ATTESTOR);
    expect(result.attestationsTruncated).toBe(true);
    expect(result.revocationsTruncated).toBe(true);
  });
});
