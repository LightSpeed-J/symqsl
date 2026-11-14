import { afterEach, describe, expect, it, vi } from 'vitest';
import { config } from '../config.js';
import { getAccountInfo, listAccountMetadata } from './restClient.js';

// Checks the exact URLs the directory calls build: mocked service tests can't catch a request the
// real gateway refuses (e.g. a hex address on /accounts/{accountId}, which it answers with 409).
describe('restClient request paths', () => {
  const fetchMock = vi.fn(() => Promise.resolve(new Response('{}', { status: 200 })));
  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockClear();
  });

  it('queries account metadata by scoped key, account metadata type and page size', async () => {
    vi.stubGlobal('fetch', fetchMock);
    await listAccountMetadata('803DE5775991287D', 100);
    expect(fetchMock).toHaveBeenCalledWith(
      `${config.symbolNodeUrl}/metadata?scopedMetadataKey=803DE5775991287D&metadataType=0&pageSize=100`,
      expect.anything(),
    );
  });

  it('fetches an account by the address it is given', async () => {
    vi.stubGlobal('fetch', fetchMock);
    await getAccountInfo('TBCANOYMCH7LHOCAXPPKGFPL5GCVR6HLQ33MNGY');
    expect(fetchMock).toHaveBeenCalledWith(
      `${config.symbolNodeUrl}/accounts/TBCANOYMCH7LHOCAXPPKGFPL5GCVR6HLQ33MNGY`,
      expect.anything(),
    );
  });
});
