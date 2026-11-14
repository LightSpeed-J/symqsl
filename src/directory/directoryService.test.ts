import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SymbolFacade } from 'symbol-sdk/symbol';
import type { Address } from 'symbol-sdk/symbol';
import { getFacade } from '../../client/facade.js';
import { accountFromPrivateKey, buildCallsignClaimTransaction } from '../../client/transactionBuilder.js';

vi.mock('../symbol/restClient.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../symbol/restClient.js')>()),
  listAccountMetadata: vi.fn(),
  getAccountInfo: vi.fn(),
}));
vi.mock('../symbol/networkInfo.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../symbol/networkInfo.js')>()),
  getNetworkIdentifier: vi.fn(() => Promise.resolve('testnet')),
}));

const { listAccountMetadata, getAccountInfo, SymbolRestError } = await import('../symbol/restClient.js');
const { assertCallsignClaimShape, assertCallsignClaimSubmission, lookupCallsign, MAX_CLAIMS_PER_LOOKUP } =
  await import('./directoryService.js');
const { callsignClaimKey, encodeCallsignClaim, metadataKeyHex } = await import('./callsign.js');
const { addressHexToBase32 } = await import('../symbol/address.js');

const facade = getFacade('testnet');
const STATION_KEY = '1'.repeat(64);
const OTHER_KEY = '2'.repeat(64);
const station = accountFromPrivateKey(facade, STATION_KEY);
const other = accountFromPrivateKey(facade, OTHER_KEY);

const context = {
  generationHashSeed: Buffer.from(facade.network.generationHashSeed.bytes),
  minFeeMultiplier: 100n,
  networkTimeMs: BigInt(facade.now().timestamp),
  maxTransactionLifetimeMs: 21_600_000n,
  network: 'testnet' as const,
};

function claimPayload(callsign = 'JA1ABC', keyPair = station.keyPair): string {
  return buildCallsignClaimTransaction({ facade, keyPair, network: 'testnet', callsign, feeMultiplier: 100n })
    .payloadJson;
}

/** Signs an arbitrary aggregate complete of `embedded` with the station key (for shapes the builder never makes). */
function signedAggregate(embedded: ReturnType<typeof facade.transactionFactory.createEmbedded>[], fee = 1_000_000n) {
  const aggregate = facade.transactionFactory.create({
    type: 'aggregate_complete_transaction_v3',
    signerPublicKey: station.keyPair.publicKey,
    fee,
    deadline: facade.now().addHours(2).timestamp,
    transactionsHash: SymbolFacade.hashEmbeddedTransactions(embedded),
    transactions: embedded,
  });
  return facade.transactionFactory.static.attachSignature(
    aggregate,
    facade.signTransaction(station.keyPair, aggregate),
  );
}

function metadataEmbedded(overrides: Record<string, unknown> = {}) {
  const value = encodeCallsignClaim({ network: 'testnet', callsign: 'JA1ABC' });
  return facade.transactionFactory.createEmbedded({
    type: 'account_metadata_transaction_v1',
    signerPublicKey: station.keyPair.publicKey,
    targetAddress: facade.network.publicKeyToAddress(station.keyPair.publicKey) as Address,
    scopedMetadataKey: callsignClaimKey('JA1ABC'),
    valueSizeDelta: value.length,
    value,
    ...overrides,
  });
}

describe('assertCallsignClaimSubmission', () => {
  it('accepts a claim built by the CLI and reports its hash, signer and callsign', () => {
    const built = buildCallsignClaimTransaction({
      facade,
      keyPair: station.keyPair,
      network: 'testnet',
      callsign: 'ja1abc',
      feeMultiplier: 100n,
    });
    expect(assertCallsignClaimSubmission(built.payloadJson, context, station.keyPair.publicKey.toString())).toEqual({
      transactionHash: built.hash,
      signerPublicKey: station.keyPair.publicKey.toString(),
      callsign: 'JA1ABC',
    });
  });

  it('refuses a claim signed by someone other than the authenticated request signer', () => {
    expect(() => assertCallsignClaimSubmission(claimPayload(), context, OTHER_KEY)).toThrow(
      'authenticated request signer',
    );
  });

  it('refuses a claim for another network or with a bad signature', () => {
    expect(() => assertCallsignClaimSubmission(claimPayload(), { ...context, network: 'mainnet' })).toThrow(
      "this server's network",
    );
    expect(() =>
      assertCallsignClaimSubmission(claimPayload(), { ...context, generationHashSeed: Buffer.alloc(32) }),
    ).toThrow('invalid signature');
  });

  it('refuses anything but exactly one self-targeted metadata entry', () => {
    const transfer = facade.transactionFactory.createEmbedded({
      type: 'transfer_transaction_v1',
      signerPublicKey: station.keyPair.publicKey,
      recipientAddress: facade.network.publicKeyToAddress(other.keyPair.publicKey) as Address,
      mosaics: [{ mosaicId: 0x72c0212e67a08bcen, amount: 1_000_000n }],
    });
    expect(() => assertCallsignClaimSubmission(signedAggregate([metadataEmbedded(), transfer]), context)).toThrow(
      'exactly one account metadata',
    );
    expect(() => assertCallsignClaimSubmission(signedAggregate([transfer]), context)).toThrow(
      'exactly one account metadata',
    );
    expect(() =>
      assertCallsignClaimSubmission(
        signedAggregate([
          metadataEmbedded({ targetAddress: facade.network.publicKeyToAddress(other.keyPair.publicKey) as Address }),
        ]),
        context,
      ),
    ).toThrow("signer's own account");
  });

  it('refuses a key that does not match the callsign, an update, or an invalid value', () => {
    expect(() =>
      assertCallsignClaimSubmission(
        signedAggregate([metadataEmbedded({ scopedMetadataKey: callsignClaimKey('W1AW') })]),
        context,
      ),
    ).toThrow('does not match the claimed callsign');
    expect(() =>
      assertCallsignClaimSubmission(signedAggregate([metadataEmbedded({ valueSizeDelta: 1 })]), context),
    ).toThrow('only new claims');
    const bad = new Uint8Array([0, ...new TextEncoder().encode('{"type":"symqsl-callsign-v1"}')]);
    expect(() =>
      assertCallsignClaimSubmission(
        signedAggregate([metadataEmbedded({ value: bad, valueSizeDelta: bad.length })]),
        context,
      ),
    ).toThrow('claim value is invalid');
  });

  it('refuses an underpaid fee and an unworkable deadline', () => {
    expect(() => assertCallsignClaimSubmission(signedAggregate([metadataEmbedded()], 1n), context)).toThrow('fee');
    expect(() =>
      assertCallsignClaimSubmission(claimPayload(), {
        ...context,
        networkTimeMs: context.networkTimeMs + 3n * 3_600_000n,
      }),
    ).toThrow('deadline');
    expect(() =>
      assertCallsignClaimSubmission(claimPayload(), { ...context, maxTransactionLifetimeMs: 3_600_000n }),
    ).toThrow('deadline');
  });

  it('refuses malformed payloads with 400', () => {
    expect(() => assertCallsignClaimSubmission('{"payload":"zz"}', context)).toThrow(
      expect.objectContaining({ status: 400 }) as Error,
    );
  });
});

describe('assertCallsignClaimShape', () => {
  it('checks everything but the fee and deadline, so it needs only the cached network values', () => {
    const built = buildCallsignClaimTransaction({
      facade,
      keyPair: station.keyPair,
      network: 'testnet',
      callsign: 'JA1ABC',
      feeMultiplier: 0n,
    });
    const networkOnly = { generationHashSeed: context.generationHashSeed, network: context.network };
    const checked = assertCallsignClaimShape(built.payloadJson, networkOnly);
    expect(checked.claim).toEqual({
      transactionHash: built.hash,
      signerPublicKey: station.keyPair.publicKey.toString(),
      callsign: 'JA1ABC',
    });
    // The zero fee is only caught by the full check.
    expect(() => assertCallsignClaimSubmission(built.payloadJson, context)).toThrow(/fee is below/);
  });
});

describe('lookupCallsign', () => {
  const keyHex = metadataKeyHex(callsignClaimKey('JA1ABC'));
  const value = Buffer.from(encodeCallsignClaim({ network: 'testnet', callsign: 'JA1ABC' }))
    .toString('hex')
    .toUpperCase();
  const addressHex = (publicKey: string) =>
    Buffer.from(
      (facade.network.publicKeyToAddress(accountFromPrivateKey(facade, publicKey).keyPair.publicKey) as Address).bytes,
    )
      .toString('hex')
      .toUpperCase();
  const entry = (source: string, target = source, entryValue = value) => ({
    metadataEntry: {
      sourceAddress: source,
      targetAddress: target,
      scopedMetadataKey: keyHex,
      metadataType: 0,
      value: entryValue,
    },
  });

  beforeEach(() => {
    vi.mocked(listAccountMetadata).mockReset();
    vi.mocked(getAccountInfo).mockReset();
    vi.mocked(getAccountInfo).mockImplementation((address: string) => {
      for (const key of [STATION_KEY, OTHER_KEY]) {
        if (addressHexToBase32(addressHex(key)) === address) {
          return Promise.resolve({
            account: { publicKey: accountFromPrivateKey(facade, key).keyPair.publicKey.toString() },
          });
        }
      }
      return Promise.reject(new SymbolRestError(404, 'not found'));
    });
  });

  it('skips malformed page elements instead of failing the whole lookup', async () => {
    vi.mocked(listAccountMetadata).mockResolvedValue({
      data: [null, 'x', 7, {}, { metadataEntry: null }, { metadataEntry: 'x' }, entry(addressHex(STATION_KEY))],
    });
    const result = await lookupCallsign('JA1ABC');
    expect(result.claims.map((claim) => claim.address)).toEqual([addressHex(STATION_KEY)]);
    expect(result.truncated).toBe(false);
  });

  it('returns the self-claims with their public keys, skipping entries that are not self-claims of this callsign', async () => {
    const otherClaimValue = Buffer.from(encodeCallsignClaim({ network: 'testnet', callsign: 'W1AW' })).toString('hex');
    const mainnetValue = Buffer.from(encodeCallsignClaim({ network: 'mainnet', callsign: 'JA1ABC' })).toString('hex');
    vi.mocked(listAccountMetadata).mockResolvedValue({
      data: [
        entry(addressHex(STATION_KEY)),
        entry(addressHex(OTHER_KEY), addressHex(STATION_KEY)), // source != target: not a self-claim
        entry(addressHex(OTHER_KEY), addressHex(OTHER_KEY), otherClaimValue),
        entry(addressHex(OTHER_KEY), addressHex(OTHER_KEY), mainnetValue),
      ],
    });
    const result = await lookupCallsign('ja1abc');
    expect(listAccountMetadata).toHaveBeenCalledWith(keyHex, 100);
    // The node only accepts base32 addresses on /accounts/{accountId} (hex gets 409).
    expect(getAccountInfo).toHaveBeenCalledWith(addressHexToBase32(addressHex(STATION_KEY)));
    expect(result).toEqual({
      callsign: 'JA1ABC',
      scopedMetadataKey: keyHex,
      claims: [{ address: addressHex(STATION_KEY), publicKey: station.keyPair.publicKey.toString(), value }],
      truncated: false,
    });
  });

  it('drops a claim whose account key does not derive its address, and marks failed lookups as truncated', async () => {
    vi.mocked(listAccountMetadata).mockResolvedValue({
      data: [entry(addressHex(STATION_KEY)), entry(addressHex(OTHER_KEY))],
    });
    vi.mocked(getAccountInfo).mockImplementation((address: string) =>
      address === addressHexToBase32(addressHex(STATION_KEY))
        ? Promise.resolve({ account: { publicKey: other.keyPair.publicKey.toString() } })
        : Promise.reject(new Error('node down')),
    );
    await expect(lookupCallsign('JA1ABC')).resolves.toMatchObject({ claims: [], truncated: true });
  });

  it(`returns at most ${MAX_CLAIMS_PER_LOOKUP} claims, flagged truncated`, async () => {
    vi.mocked(listAccountMetadata).mockResolvedValue({
      data: Array.from({ length: 12 }, () => entry(addressHex(STATION_KEY))),
    });
    const result = await lookupCallsign('JA1ABC');
    expect(getAccountInfo).toHaveBeenCalledTimes(MAX_CLAIMS_PER_LOOKUP);
    expect(result.truncated).toBe(true);
  });
});
