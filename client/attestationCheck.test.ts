import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  aggregateCosignatures,
  embeddedTransactions,
  parseTransactionPayload,
} from '../src/symbol/transactionPayload.js';

const api = vi.hoisted(() => ({ lookupAttestations: vi.fn() }));
vi.mock('./apiClient.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./apiClient.js')>()),
  lookupAttestations: api.lookupAttestations,
}));

const { checkAttestations } = await import('./attestationCheck.js');
const { buildAttestationRequest, checkAttestationRequest, cosignAttestation } = await import('./attestationBuilder.js');
const { getFacade } = await import('./facade.js');
const { accountFromPrivateKey } = await import('./transactionBuilder.js');

const facade = getFacade('testnet');
const attestor = accountFromPrivateKey(facade, '3'.repeat(64));
const station = accountFromPrivateKey(facade, '4'.repeat(64));
const trusted = [{ publicKey: attestor.keyPair.publicKey.toString(), name: 'Club A' }];

/** A real cosigned attestation, as the server's lookupAttestations would report it (uppercase hex). */
function serverEntry() {
  const request = buildAttestationRequest({
    facade,
    network: 'testnet',
    attestorKeyPair: attestor.keyPair,
    stationPublicKeyHex: station.keyPair.publicKey.toString(),
    callsign: 'QA1ABC',
    method: 'license-document',
    validUntil: '2099-12-31T23:59:59Z',
    feeMultiplier: 100n,
  });
  const checked = checkAttestationRequest({
    facade,
    network: 'testnet',
    stationPublicKey: station.keyPair.publicKey,
    request,
  });
  if (!checked.ok) throw new Error('setup');
  const parsed = parseTransactionPayload(
    (JSON.parse(cosignAttestation(facade, checked, station.keyPair)) as { payload: string }).payload,
  );
  const [metadata] = embeddedTransactions(parsed, { allowCosignatures: true });
  if (metadata.kind !== 'accountMetadata') throw new Error('setup');
  return {
    hash: checked.hash,
    height: '100',
    timestamp: facade.now().timestamp.toString(),
    signerPublicKey: parsed.signerPublicKey,
    signature: parsed.signature.toString('hex').toUpperCase(),
    maxFee: parsed.fee.toString(),
    deadline: parsed.deadline.toString(),
    cosignatures: aggregateCosignatures(parsed).map((c) => ({
      version: c.version.toString(),
      signerPublicKey: c.signerPublicKey,
      signature: c.signature.toString('hex').toUpperCase(),
    })),
    value: metadata.value.toString('hex').toUpperCase(),
  };
}

const check = () =>
  checkAttestations({
    serverUrl: 'http://x',
    facade,
    network: 'testnet',
    stationPublicKey: station.keyPair.publicKey.toString(),
    callsign: 'QA1ABC',
    at: { timeMs: Date.now() },
    trusted,
  });

beforeEach(() => api.lookupAttestations.mockReset());

describe('checkAttestations (TODO-023)', () => {
  it("attests from the server's entries once they verify locally", async () => {
    api.lookupAttestations.mockResolvedValue({
      attestations: [serverEntry()],
      attestationsTruncated: false,
      revocations: [],
      revocationsTruncated: false,
    });
    const result = await check();
    expect(result.attestedBy.map((by) => by.attestor.name)).toEqual(['Club A']);
    expect(result.unknown).toEqual([]);
  });

  it.each([
    ['revocationsTruncated missing', { revocationsTruncated: undefined }],
    [
      'a revocation that does not verify',
      { revocations: [{ hash: 'x', message: '007B2274797065223A2273796D71736C2D7265766F6B652D7631227D' }] },
    ],
    ['revocations not a list', { revocations: 'none' }],
  ])('attests nothing when %s', async (_name, overrides) => {
    api.lookupAttestations.mockResolvedValue({
      attestations: [serverEntry()],
      attestationsTruncated: false,
      revocations: [],
      revocationsTruncated: false,
      ...overrides,
    });
    const result = await check();
    expect(result.attestedBy).toEqual([]);
    expect(result.unknown.map((a) => a.name)).toEqual(['Club A']);
  });

  it("ignores an attestor's ordinary transfers to the station (XYM, notes)", async () => {
    api.lookupAttestations.mockResolvedValue({
      attestations: [serverEntry()],
      attestationsTruncated: false,
      revocations: [{ hash: 'A'.repeat(64), message: '0048656C6C6F' }, { hash: 'B'.repeat(64) }],
      revocationsTruncated: false,
    });
    const result = await check();
    expect(result.attestedBy).toHaveLength(1);
    expect(result.unknown).toEqual([]);
  });

  it("ignores a malformed revocation-like entry above the attestor's cutoff height", async () => {
    api.lookupAttestations.mockResolvedValue({
      attestations: [serverEntry()],
      attestationsTruncated: false,
      revocations: [{ hash: 'x', height: '500', message: '007B2274797065223A2273796D71736C2D7265766F6B652D7631227D' }],
      revocationsTruncated: false,
    });
    const result = await checkAttestations({
      serverUrl: 'http://x',
      facade,
      network: 'testnet',
      stationPublicKey: station.keyPair.publicKey.toString(),
      callsign: 'QA1ABC',
      at: { timeMs: Date.now() },
      trusted: [{ ...trusted[0], cutoffHeight: 200n }],
    });
    expect(result.attestedBy).toHaveLength(1);
    expect(result.unknown).toEqual([]);
  });

  it.each([
    [undefined, undefined],
    [200n, '200'],
    [999_999_999_999_999n, '999999999999999'],
    // Out of the search's range (2^63 and up would empty the node's answer): not sent.
    [0n, undefined],
    [1_000_000_000_000_000n, undefined],
    [9_223_372_036_854_775_808n, undefined],
  ])('bounds the search by a cutoff of %s as %s', async (cutoffHeight, toHeight) => {
    api.lookupAttestations.mockResolvedValue(null);
    await checkAttestations({
      serverUrl: 'http://x',
      facade,
      network: 'testnet',
      stationPublicKey: station.keyPair.publicKey.toString(),
      callsign: 'QA1ABC',
      at: { timeMs: Date.now() },
      trusted: [{ ...trusted[0], ...(cutoffHeight === undefined ? {} : { cutoffHeight }) }],
    });
    expect(api.lookupAttestations).toHaveBeenCalledWith(
      'http://x',
      station.keyPair.publicKey.toString(),
      trusted[0].publicKey,
      toHeight,
    );
  });

  it('marks a truncated attestation list, or an answer that is not an object, as not fully checked', async () => {
    api.lookupAttestations.mockResolvedValue({
      attestations: [],
      attestationsTruncated: true,
      revocations: [],
      revocationsTruncated: false,
    });
    expect((await check()).unknown).toHaveLength(1);
    api.lookupAttestations.mockResolvedValue(null); // a server answering something that isn't an object
    expect((await check()).unknown).toHaveLength(1);
  });
});
