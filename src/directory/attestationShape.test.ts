import { SymbolFacade, type Address } from 'symbol-sdk/symbol';
import { describe, expect, it } from 'vitest';
import { getFacade } from '../../client/facade.js';
import { accountFromPrivateKey } from '../../client/transactionBuilder.js';
import { attestationKey, encodeAttestation, encodeRevocation } from './attestation.js';
import { assertAttestationShape, assertRevocationShape } from './attestationService.js';

// The server's shape check for POST /callsigns/attestations (TODO-023): everything but exactly an
// attestation cosigned by the target account is refused before anything is relayed.
const facade = getFacade('testnet');
const attestor = accountFromPrivateKey(facade, '3'.repeat(64));
const station = accountFromPrivateKey(facade, '4'.repeat(64));
const other = accountFromPrivateKey(facade, '5'.repeat(64));
const context = {
  generationHashSeed: Buffer.from(facade.network.generationHashSeed.bytes),
  network: 'testnet' as const,
};
const attestation = {
  network: 'testnet' as const,
  callsign: 'JA1ABC',
  method: 'license-document',
  validUntil: '2027-11-14T23:59:59Z',
};
const addressOf = (account: typeof station) => facade.network.publicKeyToAddress(account.keyPair.publicKey) as Address;

function metadata(overrides: Record<string, unknown> = {}) {
  const value = encodeAttestation(attestation);
  return facade.transactionFactory.createEmbedded({
    type: 'account_metadata_transaction_v1',
    signerPublicKey: attestor.keyPair.publicKey,
    targetAddress: addressOf(station),
    scopedMetadataKey: attestationKey('JA1ABC', '2027-11-14T23:59:59Z'),
    valueSizeDelta: value.length,
    value,
    ...overrides,
  });
}

function payload(embedded: ReturnType<typeof metadata>[], cosigners: (typeof station)[] = [station]): string {
  const aggregate = facade.transactionFactory.create({
    type: 'aggregate_complete_transaction_v3',
    signerPublicKey: attestor.keyPair.publicKey,
    fee: 100000n,
    deadline: facade.now().addHours(1).timestamp,
    transactionsHash: SymbolFacade.hashEmbeddedTransactions(embedded),
    transactions: embedded,
  });
  facade.transactionFactory.static.attachSignature(aggregate, facade.signTransaction(attestor.keyPair, aggregate));
  for (const cosigner of cosigners) {
    (aggregate as unknown as { cosignatures: unknown[] }).cosignatures.push(
      facade.cosignTransaction(cosigner.keyPair, aggregate, false),
    );
  }
  return facade.transactionFactory.static.attachSignature(aggregate, aggregate.signature);
}

describe('assertAttestationShape (TODO-023)', () => {
  it('accepts exactly an attestation cosigned by the target account', () => {
    expect(assertAttestationShape(payload([metadata()]), context).claim.callsign).toBe('JA1ABC');
  });

  it.each([
    ['an extra embedded transaction', () => payload([metadata(), metadata({ scopedMetadataKey: 1n })]), 'exactly one'],
    ['an update instead of a new entry', () => payload([metadata({ valueSizeDelta: 0 })]), 'only new attestations'],
    [
      'a key that does not match the value',
      () => payload([metadata({ scopedMetadataKey: 12345n })]),
      'key does not match',
    ],
    [
      "the attestor's own account as the target",
      () => payload([metadata({ targetAddress: addressOf(attestor) })], [attestor]),
      'another account than the attestor',
    ],
    ['no cosignature', () => payload([metadata()], []), 'exactly one version-0 cosignature'],
    ['two cosignatures', () => payload([metadata()], [station, other]), 'exactly one version-0 cosignature'],
    ['a cosignature by someone else', () => payload([metadata()], [other]), 'cosignature must be by the account'],
  ])('refuses %s', (_name, build, message) => {
    expect(() => assertAttestationShape(build(), context)).toThrow(message);
  });

  it('refuses a request signed by someone other than the cosigning station', () => {
    expect(() => assertAttestationShape(payload([metadata()]), context, other.keyPair.publicKey.toString())).toThrow(
      'not cosigned by the authenticated request signer',
    );
  });

  it('refuses an attestation for another network', () => {
    expect(() =>
      assertAttestationShape(
        payload([metadata({ value: encodeAttestation({ ...attestation, network: 'mainnet' }) })]),
        context,
      ),
    ).toThrow('attestation value is invalid');
  });
});

describe('assertRevocationShape (TODO-023)', () => {
  const revocationMessage = encodeRevocation({
    network: 'testnet',
    callsign: 'JA1ABC',
    effectiveFrom: '2027-01-01T00:00:00Z',
  });
  function transfer(overrides: Record<string, unknown> = {}, signer = attestor): string {
    const built = facade.transactionFactory.create({
      type: 'transfer_transaction_v1',
      signerPublicKey: signer.keyPair.publicKey,
      fee: 100000n,
      deadline: facade.now().addHours(1).timestamp,
      recipientAddress: addressOf(station),
      mosaics: [],
      message: revocationMessage,
      ...overrides,
    });
    return facade.transactionFactory.static.attachSignature(built, facade.signTransaction(signer.keyPair, built));
  }

  it('accepts a revocation to another account', () => {
    expect(assertRevocationShape(transfer(), context).claim.callsign).toBe('JA1ABC');
  });

  it.each([
    ['mosaics', () => transfer({ mosaics: [{ mosaicId: 0x72c0212e67a08bcen, amount: 1n }] }), 'carries no mosaics'],
    ['the attestor itself as recipient', () => transfer({ recipientAddress: addressOf(attestor) }), 'another account'],
    [
      'a revocation for another network',
      () =>
        transfer({
          message: encodeRevocation({ network: 'mainnet', callsign: 'JA1ABC', effectiveFrom: '2027-01-01T00:00:00Z' }),
        }),
      'revocation message is invalid',
    ],
    [
      'a message that is not a revocation',
      () => transfer({ message: new Uint8Array([0, 104, 105]) }),
      'revocation message is invalid',
    ],
  ])('refuses %s', (_name, build, message) => {
    expect(() => assertRevocationShape(build(), context)).toThrow(message);
  });

  it('refuses a request signed by someone other than the attestor', () => {
    expect(() => assertRevocationShape(transfer(), context, other.keyPair.publicKey.toString())).toThrow(
      'not signed by the authenticated request signer',
    );
  });
});
