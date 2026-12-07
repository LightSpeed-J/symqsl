import { afterEach, describe, expect, it, vi } from 'vitest';
import { config } from '../config.js';
import {
  MAX_NODE_RESPONSE_BYTES,
  SymbolRestError,
  announceTransaction,
  getAccountInfo,
  getTransactionStatus,
  listAccountMetadata,
} from './restClient.js';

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

describe('restClient responses (TODO-090)', () => {
  afterEach(() => vi.unstubAllGlobals());
  const answer = (response: Response) =>
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(response)),
    );
  const caught = async (): Promise<SymbolRestError> => {
    const error: unknown = await getTransactionStatus('A'.repeat(64)).then(
      () => undefined,
      (e: unknown) => e,
    );
    if (!(error instanceof SymbolRestError)) throw new Error('expected a SymbolRestError');
    return error;
  };

  it("keeps the node's error text out of the message, and only a one-line excerpt in the detail", async () => {
    answer(new Response(`{"code":"Secret"}\n\u001b[31m${'x'.repeat(1000)}`, { status: 409 }));
    const error = await caught();
    expect(error.status).toBe(409);
    expect(error.message).toBe('the Symbol node answered HTTP 409');
    expect(error.detail).toContain('{"code":"Secret"}');
    expect(error.detail).not.toContain('\n');
    expect(error.detail).not.toContain('\u001b');
    expect(error.detail?.length).toBeLessThan(500);
  });

  it('refuses a response larger than the limit, and one that is not JSON, with a 502', async () => {
    answer(new Response('x'.repeat(MAX_NODE_RESPONSE_BYTES + 1)));
    let error = await caught();
    expect([error.status, error.message]).toEqual([502, 'the Symbol node answered with too much data']);
    answer(new Response('<html>proxy error</html>'));
    error = await caught();
    expect([error.status, error.message]).toEqual([502, 'the Symbol node did not answer as expected']);
  });

  it('turns a node 401/407 into a 502, and refuses to follow redirects', async () => {
    answer(new Response('', { status: 401 }));
    expect((await caught()).status).toBe(502);
    answer(new Response('', { status: 407 }));
    expect((await caught()).status).toBe(502);
    const fetchMock = vi.fn(() => Promise.resolve(new Response('{}')));
    vi.stubGlobal('fetch', fetchMock);
    await getTransactionStatus('A'.repeat(64));
    expect(fetchMock).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ redirect: 'error' }));
  });

  it('keeps an excerpt of an error body over the read limit', async () => {
    answer(new Response(`start-of-page ${'x'.repeat(200 * 1024)}`, { status: 502 }));
    const error = await caught();
    expect(error.status).toBe(502);
    expect(error.detail).toContain('start-of-page');
  });

  it('cancels, rather than reads, the body of a 202', async () => {
    let cancelled = false;
    const body = new ReadableStream({
      cancel() {
        cancelled = true;
      },
    });
    answer(new Response(body, { status: 202 }));
    await expect(announceTransaction('{}')).resolves.toBeUndefined();
    expect(cancelled).toBe(true);
  });

  it('still reads a normal JSON answer', async () => {
    answer(new Response(JSON.stringify({ group: 'confirmed', hash: 'H' })));
    await expect(getTransactionStatus('A'.repeat(64))).resolves.toEqual({ group: 'confirmed', hash: 'H' });
  });
});
