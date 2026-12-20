import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getFacade } from '../../client/facade.js';
import { buildSignedHeaders } from '../../client/httpSignature.js';
import { accountFromPrivateKey } from '../../client/transactionBuilder.js';
import { createApp, type CreateAppOverrides } from '../app.js';

// A claim that passes the signature check is checked against the network's values before its
// (junk) payload is refused; give them here so no test reaches the node (TODO-086).
vi.mock('../symbol/networkInfo.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../symbol/networkInfo.js')>()),
  getNetworkIdentifier: () => Promise.resolve('testnet'),
  getGenerationHashSeed: () =>
    Promise.resolve(Buffer.from('49D6E1CE276A85B70EAFE52349AACCA389302E7A9754BCF1221E79494FC665A4', 'hex')),
}));

// How the server picks the @authority it checks signatures against (TODO-029), end to end over
// HTTP with real client-signed headers, in AUTH_MODE=required.
const keyPair = accountFromPrivateKey(getFacade('testnet'), '7'.repeat(64)).keyPair;
const body = JSON.stringify({ signedClaimPayload: { payload: 'AA' } });

let server: Server | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

function start(overrides: CreateAppOverrides): Promise<string> {
  return new Promise((resolve) => {
    server = createApp({
      accountRegistryDbPath: ':memory:',
      webUiEnabled: false,
      authMode: 'required',
      ...overrides,
    }).listen(0, () => resolve(`http://127.0.0.1:${(server?.address() as AddressInfo).port}`));
  });
}

async function post(baseUrl: string, authority: string, extraHeaders: Record<string, string> = {}): Promise<number> {
  const headers = buildSignedHeaders({ method: 'POST', authority, path: '/callsigns/claims', body, keyPair });
  const response = await fetch(`${baseUrl}/callsigns/claims`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers, ...extraHeaders },
    body,
  });
  return response.status;
}

// 400 = the signature passed and the (junk) payload was refused; 401 = the signature did not.
describe('@authority selection (TODO-029)', () => {
  it('with from-host, accepts a signature for the Host the client used and refuses another', async () => {
    const baseUrl = await start({ publicAuthority: 'from-host' });
    expect(await post(baseUrl, new URL(baseUrl).host)).toBe(400);
    expect(await post(baseUrl, 'other.example')).toBe(401);
  });

  it('with PUBLIC_AUTHORITY, checks against it rather than the Host header', async () => {
    const baseUrl = await start({ publicAuthority: 'symqsl.example' });
    expect(await post(baseUrl, 'symqsl.example')).toBe(400);
    expect(await post(baseUrl, new URL(baseUrl).host)).toBe(401);
  });

  it('never takes the authority from X-Forwarded-Host, even behind a trusted proxy', async () => {
    const baseUrl = await start({ publicAuthority: 'from-host', trustProxy: 1 });
    expect(await post(baseUrl, 'other.example', { 'X-Forwarded-Host': 'other.example' })).toBe(401);
  });
});

describe('required mode without a public authority (TODO-029)', () => {
  it('refuses to build the app rather than silently trusting Host', () => {
    expect(() => createApp({ accountRegistryDbPath: ':memory:', authMode: 'required' })).toThrow(
      'AUTH_MODE=required needs a public authority',
    );
  });
});
