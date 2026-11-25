import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getFacade } from '../../client/facade.js';
import { accountFromPrivateKey, buildCallsignClaimTransaction } from '../../client/transactionBuilder.js';
import { SymqslApiError } from '../../client/apiClient.js';
import { submitCallsignClaim } from '../../client/signedApi.js';
import { createApp, type CreateAppOverrides } from '../app.js';

const facade = getFacade('testnet');
const station = accountFromPrivateKey(facade, '1'.repeat(64));
const context = () =>
  Promise.resolve({
    generationHashSeed: Buffer.from(facade.network.generationHashSeed.bytes),
    minFeeMultiplier: 100n,
    networkTimeMs: BigInt(facade.now().timestamp),
    maxTransactionLifetimeMs: 21_600_000n,
    network: 'testnet' as const,
  });

let server: Server | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

function start(overrides: CreateAppOverrides): Promise<string> {
  return new Promise((resolve) => {
    server = createApp({ accountRegistryDbPath: ':memory:', webUiEnabled: false, ...overrides }).listen(0, () => {
      resolve(`http://127.0.0.1:${(server?.address() as AddressInfo).port}`);
    });
  });
}

describe('POST /callsigns/claims', () => {
  it('relays a valid self-claim and answers 202 with its hash and callsign', async () => {
    const relay = vi.fn((_payloadJson: string) => Promise.resolve());
    const baseUrl = await start({ claimContextProvider: context, relayCallsignClaim: relay });
    const built = buildCallsignClaimTransaction({
      facade,
      keyPair: station.keyPair,
      network: 'testnet',
      callsign: 'JA1ABC',
      feeMultiplier: 100n,
    });
    const response = await fetch(`${baseUrl}/callsigns/claims`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ signedClaimPayload: JSON.parse(built.payloadJson) as unknown }),
    });
    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toEqual({
      transactionHash: built.hash,
      signerPublicKey: station.keyPair.publicKey.toString(),
      callsign: 'JA1ABC',
      state: 'announced',
    });
    // The route relays the payload object re-serialized (requirePayloadObject), so compare it as JSON.
    expect(relay).toHaveBeenCalledTimes(1);
    expect(JSON.parse(relay.mock.calls[0][0])).toEqual(JSON.parse(built.payloadJson));
  });

  it('answers 400 without relaying anything for a malformed body or payload', async () => {
    const relay = vi.fn(() => Promise.resolve());
    const baseUrl = await start({ claimContextProvider: context, relayCallsignClaim: relay });
    for (const body of [{}, { signedClaimPayload: { payload: 'zz' } }]) {
      const response = await fetch(`${baseUrl}/callsigns/claims`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(400);
    }
    expect(relay).not.toHaveBeenCalled();
  });

  it('spends the process-wide claim budget only on well-formed claims', async () => {
    const relay = vi.fn(() => Promise.resolve());
    const baseUrl = await start({
      claimContextProvider: context,
      relayCallsignClaim: relay,
      callsignClaimsPerMinute: 1,
      callsignClaimsPerIpPerMinute: 10,
    });
    const post = (signedClaimPayload: unknown) =>
      fetch(`${baseUrl}/callsigns/claims`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ signedClaimPayload }),
      }).then((response) => response.status);
    const valid = JSON.parse(
      buildCallsignClaimTransaction({
        facade,
        keyPair: station.keyPair,
        network: 'testnet',
        callsign: 'JA1ABC',
        feeMultiplier: 100n,
      }).payloadJson,
    ) as unknown;
    for (let i = 0; i < 3; i++) expect(await post({ payload: 'zz' })).toBe(400);
    expect(await post(valid)).toBe(202);
    expect(await post(valid)).toBe(429);
    expect(relay).toHaveBeenCalledTimes(1);
  });

  it('limits claims per source IP, even when each comes signed by a fresh key', async () => {
    // The signature middleware limits per signing key; fresh keys cost nothing, so the route's own
    // per-IP budget is what stops one caller from spending the whole process-wide budget.
    const relay = vi.fn(() => Promise.resolve());
    const baseUrl = await start({
      claimContextProvider: context,
      relayCallsignClaim: relay,
      callsignClaimsPerIpPerMinute: 2,
    });
    const statuses = [];
    for (const digit of ['3', '4', '5']) {
      const keyPair = accountFromPrivateKey(facade, digit.repeat(64)).keyPair;
      const built = buildCallsignClaimTransaction({
        facade,
        keyPair,
        network: 'testnet',
        callsign: 'JA1ABC',
        feeMultiplier: 100n,
      });
      statuses.push(
        await submitCallsignClaim(baseUrl, built.payloadJson, keyPair).then(
          () => 202,
          (error: unknown) => (error instanceof SymqslApiError ? error.status : 0),
        ),
      );
    }
    expect(statuses).toEqual([202, 202, 429]);
    expect(relay).toHaveBeenCalledTimes(2);
  });

  it('requires a request signature in AUTH_MODE=required', async () => {
    const baseUrl = await start({ authMode: 'required', publicAuthority: 'from-host', claimContextProvider: context });
    const response = await fetch(`${baseUrl}/callsigns/claims`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(response.status).toBe(401);
  });
});

describe('GET /callsigns/:callsign', () => {
  const result = { callsign: 'JA1ABC', scopedMetadataKey: '803DE5775991287D', claims: [], truncated: false };

  it('answers the lookup for a canonical callsign (any case)', async () => {
    const lookup = vi.fn(() => Promise.resolve(result));
    const baseUrl = await start({ lookupCallsign: lookup });
    const response = await fetch(`${baseUrl}/callsigns/ja1abc`);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(result);
    expect(lookup).toHaveBeenCalledWith('ja1abc');
  });

  it('answers 400 for designators and malformed callsigns, without a lookup', async () => {
    const lookup = vi.fn(() => Promise.resolve(result));
    const baseUrl = await start({ lookupCallsign: lookup });
    for (const callsign of ['JA1ABC%2FP', 'ABC', '%EF%BC%AA%EF%BC%A11ABC', '%C3%9FJA1']) {
      expect((await fetch(`${baseUrl}/callsigns/${callsign}`)).status).toBe(400);
    }
    expect(lookup).not.toHaveBeenCalled();
  });

  it('enforces the process-wide lookup budget with 429', async () => {
    const baseUrl = await start({ lookupCallsign: () => Promise.resolve(result), callsignLookupPerMinute: 2 });
    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push((await fetch(`${baseUrl}/callsigns/JA1ABC`)).status);
    expect(statuses).toEqual([200, 200, 429]);
  });
});
