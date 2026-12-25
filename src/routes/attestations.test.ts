import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildAttestationRequest,
  buildRevocationTransfer,
  checkAttestationRequest,
  cosignAttestation,
} from '../../client/attestationBuilder.js';
import { getFacade } from '../../client/facade.js';
import { accountFromPrivateKey } from '../../client/transactionBuilder.js';
import { createApp, type CreateAppOverrides } from '../app.js';

const facade = getFacade('testnet');
const attestor = accountFromPrivateKey(facade, '3'.repeat(64));
const station = accountFromPrivateKey(facade, '4'.repeat(64));
const other = accountFromPrivateKey(facade, '5'.repeat(64));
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
    server = createApp({
      accountRegistryDbPath: ':memory:',
      webUiEnabled: false,
      claimContextProvider: context,
      ...overrides,
    }).listen(0, () => resolve(`http://127.0.0.1:${(server?.address() as AddressInfo).port}`));
  });
}

function request() {
  return buildAttestationRequest({
    facade,
    network: 'testnet',
    attestorKeyPair: attestor.keyPair,
    stationPublicKeyHex: station.keyPair.publicKey.toString(),
    callsign: 'QA1ABC',
    method: 'license-document',
    validUntil: '2027-11-14T23:59:59Z',
    feeMultiplier: 100n,
  });
}

function cosigned(cosigner = station) {
  const req = request();
  const checked = checkAttestationRequest({
    facade,
    network: 'testnet',
    stationPublicKey: station.keyPair.publicKey,
    request: req,
  });
  if (!checked.ok) throw new Error('setup');
  return { req, payloadJson: cosignAttestation(facade, checked, cosigner.keyPair) };
}

const post = (baseUrl: string, path: string, body: unknown) =>
  fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

describe('POST /callsigns/attestations (TODO-023)', () => {
  it('relays an attestation cosigned by the station', async () => {
    const relay = vi.fn((_payload: string) => Promise.resolve());
    const baseUrl = await start({ relayDirectoryTransaction: relay });
    const { req, payloadJson } = cosigned();
    const response = await post(baseUrl, '/callsigns/attestations', {
      signedAttestationPayload: JSON.parse(payloadJson) as unknown,
    });
    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toMatchObject({
      transactionHash: req.hash,
      attestorPublicKey: req.attestorPublicKey,
      stationPublicKey: req.stationPublicKey,
      callsign: 'QA1ABC',
      state: 'announced',
    });
    expect(relay).toHaveBeenCalledTimes(1);
  });

  it('refuses one without the station cosignature or cosigned by someone else', async () => {
    const relay = vi.fn((_payload: string) => Promise.resolve());
    const baseUrl = await start({ relayDirectoryTransaction: relay });
    const wrong = await post(baseUrl, '/callsigns/attestations', {
      signedAttestationPayload: JSON.parse(cosigned(other).payloadJson) as unknown,
    });
    expect(wrong.status).toBe(400);
    expect(((await wrong.json()) as { error: string }).error).toContain('cosignature must be by the account');
    // The attestor's request alone carries no cosignature.
    const checked = checkAttestationRequest({
      facade,
      network: 'testnet',
      stationPublicKey: station.keyPair.publicKey,
      request: request(),
    });
    if (!checked.ok) throw new Error('setup');
    const bare = facade.transactionFactory.static.attachSignature(checked.aggregate, checked.aggregate.signature);
    const missing = await post(baseUrl, '/callsigns/attestations', {
      signedAttestationPayload: JSON.parse(bare) as unknown,
    });
    expect(missing.status).toBe(400);
    expect(relay).not.toHaveBeenCalled();
  });
});

describe('POST /callsigns/revocations (TODO-023)', () => {
  it('relays a revocation and refuses a plain transfer', async () => {
    const relay = vi.fn((_payload: string) => Promise.resolve());
    const baseUrl = await start({ relayDirectoryTransaction: relay });
    const built = buildRevocationTransfer({
      facade,
      attestorKeyPair: attestor.keyPair,
      stationPublicKeyHex: station.keyPair.publicKey.toString(),
      revocation: { network: 'testnet', callsign: 'QA1ABC', effectiveFrom: '2027-01-01T00:00:00Z' },
      feeMultiplier: 100n,
    });
    const ok = await post(baseUrl, '/callsigns/revocations', {
      signedRevocationPayload: JSON.parse(built.payloadJson) as unknown,
    });
    expect(ok.status).toBe(202);
    await expect(ok.json()).resolves.toMatchObject({ transactionHash: built.hash, callsign: 'QA1ABC' });
    const plain = facade.transactionFactory.create({
      type: 'transfer_transaction_v1',
      signerPublicKey: attestor.keyPair.publicKey,
      fee: 100000n,
      deadline: facade.now().addHours(1).timestamp,
      recipientAddress: facade.network.publicKeyToAddress(station.keyPair.publicKey) as never,
      mosaics: [],
      message: new Uint8Array([0, 104, 105]),
    });
    const signed = facade.transactionFactory.static.attachSignature(
      plain,
      facade.signTransaction(attestor.keyPair, plain),
    );
    const refused = await post(baseUrl, '/callsigns/revocations', {
      signedRevocationPayload: JSON.parse(signed) as unknown,
    });
    expect(refused.status).toBe(400);
    expect(relay).toHaveBeenCalledTimes(1);
  });
});

describe('GET /callsigns/attestations (TODO-023)', () => {
  it('validates both keys and answers the lookup', async () => {
    const lookup = vi.fn(() =>
      Promise.resolve({ attestations: [], attestationsTruncated: false, revocations: [], revocationsTruncated: false }),
    );
    const baseUrl = await start({ lookupAttestations: lookup });
    const query = `station=${'4'.repeat(64)}&attestor=${'a'.repeat(64)}`;
    expect((await fetch(`${baseUrl}/callsigns/attestations?${query}`)).status).toBe(200);
    expect(lookup).toHaveBeenLastCalledWith('4'.repeat(64), 'A'.repeat(64), undefined);
    expect((await fetch(`${baseUrl}/callsigns/attestations?${query}&toHeight=4007259`)).status).toBe(200);
    expect(lookup).toHaveBeenLastCalledWith('4'.repeat(64), 'A'.repeat(64), '4007259');
    lookup.mockClear();
    // Out of range would come back from the node as an empty, complete-looking list.
    for (const bad of ['0', '01', '', '-1', '1.5', 'x', '1000000000000000', '9223372036854775808']) {
      const response = await fetch(`${baseUrl}/callsigns/attestations?${query}&toHeight=${bad}`);
      expect(response.status, bad).toBe(400);
    }
    expect((await fetch(`${baseUrl}/callsigns/attestations?${query}&toHeight=1&toHeight=2`)).status).toBe(400);
    expect(lookup).not.toHaveBeenCalled();
    expect((await fetch(`${baseUrl}/callsigns/attestations?station=x&attestor=y`)).status).toBe(400);
  });
});
