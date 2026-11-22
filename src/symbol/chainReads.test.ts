import { beforeEach, describe, expect, it, vi } from 'vitest';

const rest = vi.hoisted(() => ({ getTransactionStatus: vi.fn(), getAccountInfo: vi.fn() }));
vi.mock('./restClient.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./restClient.js')>()),
  getTransactionStatus: rest.getTransactionStatus,
  getAccountInfo: rest.getAccountInfo,
}));
vi.mock('./networkInfo.js', () => ({ getCurrencyMosaicId: () => Promise.resolve(0x72c0212e67a08bcen) }));

const { getCurrencyBalance, getTransactionStatusView } = await import('./chainReads.js');
const { SymbolRestError } = await import('./restClient.js');

const HASH = 'AB'.repeat(32);
const ADDRESS_HEX = '98561E4671A16BC52DAA6AD6691E8A63225B4EC08248E23F';

beforeEach(() => {
  rest.getTransactionStatus.mockReset();
  rest.getAccountInfo.mockReset();
});

describe('getTransactionStatusView', () => {
  it('keeps only fields of a known shape', async () => {
    rest.getTransactionStatus.mockResolvedValue({
      hash: HASH,
      group: 'failed',
      code: 'Failure_Core_Insufficient_Balance',
      deadline: '1',
      extra: 'x',
    });
    await expect(getTransactionStatusView(HASH.toLowerCase())).resolves.toEqual({
      hash: HASH,
      group: 'failed',
      code: 'Failure_Core_Insufficient_Balance',
    });
  });

  it('drops a code that is not a plain identifier and refuses an unknown group', async () => {
    rest.getTransactionStatus.mockResolvedValue({ hash: HASH, group: 'confirmed', code: 'x\nFAKE', height: '12' });
    await expect(getTransactionStatusView(HASH)).resolves.toEqual({ hash: HASH, group: 'confirmed', height: '12' });
    rest.getTransactionStatus.mockResolvedValue({ hash: HASH, group: 'weird' });
    await expect(getTransactionStatusView(HASH)).rejects.toThrow('unknown transaction status group');
  });
});

describe('getCurrencyBalance', () => {
  it('sums the currency mosaic only', async () => {
    rest.getAccountInfo.mockResolvedValue({
      account: {
        mosaics: [
          { id: '72C0212E67A08BCE', amount: '10000000' },
          { id: '1111111111111111', amount: '5' },
          { id: '72c0212e67a08bce', amount: 'bad' },
        ],
      },
    });
    await expect(getCurrencyBalance(ADDRESS_HEX)).resolves.toEqual({
      address: ADDRESS_HEX,
      currencyMosaicId: '72C0212E67A08BCE',
      amount: '10000000',
    });
    // The gateway accepts only base32 for /accounts/{address}.
    expect(rest.getAccountInfo).toHaveBeenCalledWith('TBLB4RTRUFV4KLNKNLLGSHUKMMRFWTWAQJEOEPY');
  });

  it('refuses an account answer without a mosaics list', async () => {
    rest.getAccountInfo.mockResolvedValue({ account: {} });
    await expect(getCurrencyBalance(ADDRESS_HEX)).rejects.toThrow('without mosaics');
  });

  it('reports 0 for an account the node has never seen', async () => {
    rest.getAccountInfo.mockRejectedValue(new SymbolRestError(404, 'not found'));
    await expect(getCurrencyBalance('TBLB4RTRUFV4KLNKNLLGSHUKMMRFWTWAQJEOEPY')).resolves.toMatchObject({ amount: '0' });
  });
});
