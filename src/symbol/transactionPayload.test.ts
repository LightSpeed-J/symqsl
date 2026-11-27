import { SymbolFacade } from 'symbol-sdk/symbol';
import type { Address } from 'symbol-sdk/symbol';
import { describe, expect, it } from 'vitest';
import { getFacade } from '../../client/facade.js';
import {
  accountFromPrivateKey,
  buildHashLockTransaction,
  buildQslAggregateBonded,
} from '../../client/transactionBuilder.js';
import { encodeQslMessage } from '../qsl/message.js';
import type { QslCardData } from '../qsl/types.js';
import {
  MalformedPayloadError,
  TRANSACTION_TYPE,
  computeTransactionHash,
  embeddedTransactions,
  hashLockDetails,
  parseTransactionPayload,
  verifyTransactionSignature,
} from './transactionPayload.js';

// Cross-checks this server-side, symbol-sdk-free reimplementation against the real symbol-sdk
// (a devDependency, usable from tests) by building transactions exactly as the CLI client does.
const SAMPLE_QSL_DATA: QslCardData = {
  fromCallsign: 'JA1ZZZ',
  toCallsign: 'JA2YYY',
  qsoDateTimeUtc: '2026-09-12T10:00:00Z',
  band: '7MHz',
  mode: 'CW',
  rstSent: '599',
  rstReceived: '599',
};

function buildSample() {
  const facade = getFacade();
  const sender = accountFromPrivateKey(facade, '1'.repeat(64));
  const recipient = accountFromPrivateKey(facade, '2'.repeat(64));
  const aggregate = buildQslAggregateBonded({
    facade,
    senderKeyPair: sender.keyPair,
    recipientPublicKeyHex: recipient.keyPair.publicKey.toString(),
    qslData: SAMPLE_QSL_DATA,
    feeMultiplier: 100n,
    approvalHours: 47,
  });
  const hashLock = buildHashLockTransaction({
    facade,
    senderKeyPair: sender.keyPair,
    aggregateTransactionHash: aggregate.hash,
    currencyMosaicId: 0x72c0212e67a08bcen,
    lockedAmountMicroXym: 10_000_000n,
    durationBlocks: 5760n,
    feeMultiplier: 100n,
  });
  const seed = Buffer.from(facade.network.generationHashSeed.bytes);
  const payloadHex = (json: string) => (JSON.parse(json) as { payload: string }).payload;
  return {
    aggregate: { ...aggregate, payloadHex: payloadHex(aggregate.payloadJson) },
    hashLock: { ...hashLock, payloadHex: payloadHex(hashLock.payloadJson) },
    senderPublicKey: sender.keyPair.publicKey.toString(),
    seed,
  };
}

describe('transactionPayload', () => {
  it('parses type, version, and signer of client-built transactions', () => {
    const { aggregate, hashLock, senderPublicKey } = buildSample();
    const parsedAggregate = parseTransactionPayload(aggregate.payloadHex);
    const parsedHashLock = parseTransactionPayload(hashLock.payloadHex);
    expect(parsedAggregate.type).toBe(TRANSACTION_TYPE.aggregateBonded);
    expect(parsedAggregate.version).toBe(3);
    expect(parsedAggregate.signerPublicKey).toBe(senderPublicKey);
    expect(parsedHashLock.type).toBe(TRANSACTION_TYPE.hashLock);
    expect(parsedHashLock.signerPublicKey).toBe(senderPublicKey);
  });

  it('computes the same transaction hashes as symbol-sdk', () => {
    const { aggregate, hashLock, seed } = buildSample();
    expect(computeTransactionHash(parseTransactionPayload(aggregate.payloadHex), seed)).toBe(aggregate.hash);
    expect(computeTransactionHash(parseTransactionPayload(hashLock.payloadHex), seed)).toBe(hashLock.hash);
  });

  it('verifies symbol-sdk transaction signatures, and rejects them under another generation hash seed', () => {
    const { aggregate, hashLock, seed } = buildSample();
    expect(verifyTransactionSignature(parseTransactionPayload(aggregate.payloadHex), seed)).toBe(true);
    expect(verifyTransactionSignature(parseTransactionPayload(hashLock.payloadHex), seed)).toBe(true);
    expect(verifyTransactionSignature(parseTransactionPayload(hashLock.payloadHex), Buffer.alloc(32))).toBe(false);
  });

  it('rejects a payload whose signed bytes were tampered with', () => {
    const { hashLock, seed } = buildSample();
    const bytes = Buffer.from(hashLock.payloadHex, 'hex');
    bytes[bytes.length - 1] ^= 0xff; // flip a bit of the locked hash
    expect(verifyTransactionSignature(parseTransactionPayload(bytes.toString('hex')), seed)).toBe(false);
  });

  it('reads the hash lock body fields and the fee exactly as the client built them', () => {
    const { aggregate, hashLock } = buildSample();
    const parsed = parseTransactionPayload(hashLock.payloadHex);
    expect(hashLockDetails(parsed)).toEqual({
      mosaicId: 0x72c0212e67a08bcen,
      amount: 10_000_000n,
      durationBlocks: 5760n,
      lockedHash: aggregate.hash,
    });
    expect(parsed.fee).toBe(hashLock.fee);
    expect(parsed.deadline).toBe(BigInt(hashLock.deadline));
    expect(parseTransactionPayload(aggregate.payloadHex).fee).toBe(aggregate.fee);
  });

  it('rejects malformed payloads', () => {
    const { aggregate } = buildSample();
    expect(() => parseTransactionPayload('')).toThrow(MalformedPayloadError);
    expect(() => parseTransactionPayload('zz')).toThrow(MalformedPayloadError);
    expect(() => parseTransactionPayload('00'.repeat(10))).toThrow(MalformedPayloadError);
    // Truncated: the size field no longer matches the actual length.
    expect(() => parseTransactionPayload(aggregate.payloadHex.slice(0, -2))).toThrow(MalformedPayloadError);
    expect(() => hashLockDetails(parseTransactionPayload(aggregate.payloadHex))).toThrow(MalformedPayloadError);
  });

  it('rejects an aggregate too short to contain its transactions hash, at parse time', () => {
    // Long enough for the common header/body and with a consistent size field, but cut off before
    // the aggregate's hashed range ends: must fail in parseTransactionPayload itself (where callers
    // translate errors to HTTP 400), not later while hashing.
    const { aggregate } = buildSample();
    const truncated = Buffer.from(aggregate.payloadHex, 'hex').subarray(0, 150);
    truncated.writeUInt32LE(truncated.length, 0);
    expect(() => parseTransactionPayload(truncated.toString('hex'))).toThrow(
      'too short to contain its transactions hash',
    );
  });

  it('lists the embedded transfers of a client-built QSL aggregate exactly as symbol-sdk built them', () => {
    const facade = getFacade();
    const sender = accountFromPrivateKey(facade, '1'.repeat(64));
    const recipient = accountFromPrivateKey(facade, '2'.repeat(64));
    const { aggregate } = buildSample();
    const embedded = embeddedTransactions(parseTransactionPayload(aggregate.payloadHex));
    const addressHex = (publicKey: typeof sender.keyPair.publicKey) =>
      Buffer.from((facade.network.publicKeyToAddress(publicKey) as { bytes: Uint8Array }).bytes)
        .toString('hex')
        .toUpperCase();
    expect(embedded).toHaveLength(2);
    expect(embedded[0]).toMatchObject({
      type: TRANSACTION_TYPE.transfer,
      signerPublicKey: sender.keyPair.publicKey.toString(),
      recipientAddress: addressHex(recipient.keyPair.publicKey),
      mosaicCount: 0,
    });
    expect(embedded[0].message).toEqual(Buffer.from(encodeQslMessage(SAMPLE_QSL_DATA)));
    expect(embedded[1]).toMatchObject({
      type: TRANSACTION_TYPE.transfer,
      signerPublicKey: recipient.keyPair.publicKey.toString(),
      recipientAddress: addressHex(sender.keyPair.publicKey),
      mosaicCount: 0,
    });
    expect(embedded[1].message).toHaveLength(0);
  });

  it('reads embedded account metadata exactly as symbol-sdk built it, including a negative size delta', () => {
    const facade = getFacade();
    const signer = accountFromPrivateKey(facade, '1'.repeat(64));
    const target = facade.network.publicKeyToAddress(
      accountFromPrivateKey(facade, '2'.repeat(64)).keyPair.publicKey,
    ) as Address;
    const embedded = [
      { scopedMetadataKey: 0x803de5775991287dn, valueSizeDelta: 5, value: Buffer.from('hello') },
      // An update that shrinks the value: the delta is a signed 16-bit field.
      { scopedMetadataKey: 0x8000000000000001n, valueSizeDelta: -3, value: Buffer.from([1, 2]) },
    ].map((fields) =>
      facade.transactionFactory.createEmbedded({
        type: 'account_metadata_transaction_v1',
        signerPublicKey: signer.keyPair.publicKey,
        targetAddress: target,
        ...fields,
      }),
    );
    const aggregate = facade.transactionFactory.create({
      type: 'aggregate_complete_transaction_v3',
      signerPublicKey: signer.keyPair.publicKey,
      fee: 0n,
      deadline: facade.now().addHours(2).timestamp,
      transactionsHash: SymbolFacade.hashEmbeddedTransactions(embedded),
      transactions: embedded,
    });
    const payload = (
      JSON.parse(
        facade.transactionFactory.static.attachSignature(aggregate, facade.signTransaction(signer.keyPair, aggregate)),
      ) as { payload: string }
    ).payload;
    const targetHex = Buffer.from(target.bytes).toString('hex').toUpperCase();
    expect(embeddedTransactions(parseTransactionPayload(payload))).toEqual([
      expect.objectContaining({
        kind: 'accountMetadata',
        type: TRANSACTION_TYPE.accountMetadata,
        version: 1,
        signerPublicKey: signer.keyPair.publicKey.toString(),
        targetAddress: targetHex,
        scopedMetadataKey: 0x803de5775991287dn,
        valueSizeDelta: 5,
        value: Buffer.from('hello'),
      }),
      expect.objectContaining({
        kind: 'accountMetadata',
        targetAddress: targetHex,
        scopedMetadataKey: 0x8000000000000001n,
        valueSizeDelta: -3,
        value: Buffer.from([1, 2]),
      }),
    ]);
  });

  it('rejects an aggregate whose embedded sizes are inconsistent', () => {
    const { aggregate } = buildSample();
    const bytes = Buffer.from(aggregate.payloadHex, 'hex');
    const firstEmbedded = 108 + 20 + 32 + 8; // header, common body, transactions hash, payload size + reserved
    bytes.writeUInt32LE(bytes.readUInt32LE(firstEmbedded) + 8, firstEmbedded);
    expect(() => embeddedTransactions(parseTransactionPayload(bytes.toString('hex')))).toThrow(MalformedPayloadError);
  });

  it('refuses non-aggregate payloads', () => {
    const { hashLock } = buildSample();
    expect(() => embeddedTransactions(parseTransactionPayload(hashLock.payloadHex))).toThrow(MalformedPayloadError);
  });

  it('rejects non-zero reserved fields or padding (checked before the transactions hash)', () => {
    const { aggregate } = buildSample();
    const original = Buffer.from(aggregate.payloadHex, 'hex');
    const aggregateReserved = 108 + 20 + 32 + 4; // header, common body, transactions hash, payload size
    const firstEmbedded = aggregateReserved + 4;
    const firstSize = original.readUInt32LE(firstEmbedded);
    const cases: [number, string][] = [
      [aggregateReserved, 'aggregate reserved field is not zero'],
      [firstEmbedded + 4, 'reserved fields or padding are not zero'], // embedded header reserved
      [firstEmbedded + 48 + 24 + 2 + 1, 'embedded transfer reserved fields are not zero'], // transfer body reserved
    ];
    // The sample's first embedded transaction must leave padding, or this case would silently go
    // untested (QA, 2026-11-27).
    expect(firstSize % 8).not.toBe(0);
    cases.push([firstEmbedded + firstSize, 'reserved fields or padding are not zero']);
    for (const [offset, reason] of cases) {
      const bytes = Buffer.from(original);
      bytes[offset] = 1;
      expect(() => embeddedTransactions(parseTransactionPayload(bytes.toString('hex')))).toThrow(reason);
    }
  });
});
