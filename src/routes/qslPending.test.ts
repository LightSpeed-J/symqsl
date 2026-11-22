import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';

// TODO-030 (c): a card the node no longer (or never) holds as partial answers 404 through the route,
// via the shared error handler — the REST client is mocked, so no Symbol node is needed.
const rest = vi.hoisted(() => ({ getPartialTransaction: vi.fn() }));
vi.mock('../symbol/restClient.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../symbol/restClient.js')>()),
  getPartialTransaction: rest.getPartialTransaction,
}));

const { createApp } = await import('../app.js');
const { SymbolRestError } = await import('../symbol/restClient.js');

let server: Server | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

function start(): Promise<string> {
  return new Promise((resolve) => {
    server = createApp({ accountRegistryDbPath: ':memory:', webUiEnabled: false }).listen(0, () =>
      resolve(`http://127.0.0.1:${(server?.address() as AddressInfo).port}`),
    );
  });
}

describe('GET /qsl/:hash/pending (TODO-030 (c))', () => {
  it("answers 404 when the node's partial cache does not hold the card", async () => {
    rest.getPartialTransaction.mockRejectedValue(new SymbolRestError(404, 'not found'));
    const baseUrl = await start();
    expect((await fetch(`${baseUrl}/qsl/${'A'.repeat(64)}/pending`)).status).toBe(404);
    expect(rest.getPartialTransaction).toHaveBeenCalledTimes(1);
  });
});
