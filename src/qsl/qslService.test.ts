import { describe, expect, it } from 'vitest';
import { getFacade } from '../../client/facade.js';
import {
  accountFromPrivateKey,
  buildHashLockTransaction,
  buildQslAggregateBonded,
} from '../../client/transactionBuilder.js';
import { encodeQslMessage } from './message.js';
import {
  InvalidQslSubmissionError,
  assertConsistentQslSubmission,
  extractQslData,
  type CreateQslCardInput,
} from './qslService.js';
import type { QslCardData } from './types.js';

const SAMPLE_QSL_DATA: QslCardData = {
  fromCallsign: 'JA1ZZZ',
  toCallsign: 'JA2YYY',
  qsoDateTimeUtc: '2026-09-12T10:00:00Z',
  band: '7MHz',
  mode: 'CW',
  rstSent: '599',
  rstReceived: '599',
};

/**
 * Builds a fixture matching the real Symbol REST Gateway's confirmed-transaction JSON shape for an
 * aggregate with two embedded transfers: a message-bearing one (the QSL data, from the sender) and
 * a message-less one (the recipient's zero-value acknowledgement) — see
 * `client/transactionBuilder.ts`'s `buildQslAggregateBonded` for why there are two.
 */
function confirmedAggregateFixture(qslData: QslCardData): Record<string, unknown> {
  const messageHex = Buffer.from(encodeQslMessage(qslData)).toString('hex');
  return {
    transaction: {
      transactions: [
        { transaction: { message: messageHex } },
        { transaction: {} }, // the acknowledgement transfer: no `message` field at all, like the real REST gateway
      ],
    },
  };
}

describe('extractQslData', () => {
  it('finds the message-bearing embedded transfer among the two and decodes it', () => {
    const fixture = confirmedAggregateFixture(SAMPLE_QSL_DATA);
    expect(extractQslData(fixture)).toEqual(SAMPLE_QSL_DATA);
  });

  it('works regardless of which position the message-bearing transfer is in', () => {
    const messageHex = Buffer.from(encodeQslMessage(SAMPLE_QSL_DATA)).toString('hex');
    const fixture = {
      transaction: {
        transactions: [{ transaction: {} }, { transaction: { message: messageHex } }],
      },
    };
    expect(extractQslData(fixture)).toEqual(SAMPLE_QSL_DATA);
  });

  it('throws a clear error when no embedded transaction has a message', () => {
    const fixture = {
      transaction: { transactions: [{ transaction: {} }, { transaction: {} }] },
    };
    expect(() => extractQslData(fixture)).toThrow('0 embedded transfers with a message');
  });

  it('throws a clear error when more than one embedded transaction has a message', () => {
    const messageHex = Buffer.from(encodeQslMessage(SAMPLE_QSL_DATA)).toString('hex');
    const fixture = {
      transaction: {
        transactions: [{ transaction: { message: messageHex } }, { transaction: { message: messageHex } }],
      },
    };
    expect(() => extractQslData(fixture)).toThrow('2 embedded transfers with a message');
  });

  it('throws when there are no embedded transactions at all', () => {
    const fixture = { transaction: { transactions: [] } };
    expect(() => extractQslData(fixture)).toThrow('0 embedded transfers with a message');
  });
});

/** Builds a genuine submission exactly as `client/cli.ts`'s `create` does. */
function buildSubmission(qslData: QslCardData, senderPrivateKey = '1'.repeat(64)) {
  const facade = getFacade();
  const sender = accountFromPrivateKey(facade, senderPrivateKey);
  const recipient = accountFromPrivateKey(facade, '2'.repeat(64));
  const aggregate = buildQslAggregateBonded({
    facade,
    senderKeyPair: sender.keyPair,
    recipientPublicKeyHex: recipient.keyPair.publicKey.toString(),
    qslData,
    feeMultiplier: 100n,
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
  const input: CreateQslCardInput = {
    signedHashLockPayload: hashLock.payloadJson,
    signedAggregatePayload: aggregate.payloadJson,
    aggregateTransactionHash: aggregate.hash,
    hashLockTransactionHash: hashLock.hash,
  };
  return {
    input,
    seed: Buffer.from(facade.network.generationHashSeed.bytes),
    senderPublicKey: sender.keyPair.publicKey.toString(),
  };
}

describe('assertConsistentQslSubmission', () => {
  it('accepts a genuine client-built submission, with or without an expected signer', () => {
    const { input, seed, senderPublicKey } = buildSubmission(SAMPLE_QSL_DATA);
    expect(() => assertConsistentQslSubmission(input, seed)).not.toThrow();
    expect(() => assertConsistentQslSubmission(input, seed, senderPublicKey.toLowerCase())).not.toThrow();
    // Hashes are case-insensitive hex, like everywhere else in the API.
    const lowercased = {
      ...input,
      aggregateTransactionHash: input.aggregateTransactionHash.toLowerCase(),
      hashLockTransactionHash: input.hashLockTransactionHash.toLowerCase(),
    };
    expect(() => assertConsistentQslSubmission(lowercased, seed)).not.toThrow();
  });

  it('rejects claimed hashes that do not match the payloads', () => {
    const { input, seed } = buildSubmission(SAMPLE_QSL_DATA);
    expect(() => assertConsistentQslSubmission({ ...input, hashLockTransactionHash: 'A'.repeat(64) }, seed)).toThrow(
      'hashLockTransactionHash does not match',
    );
    expect(() => assertConsistentQslSubmission({ ...input, aggregateTransactionHash: 'A'.repeat(64) }, seed)).toThrow(
      'aggregateTransactionHash does not match',
    );
  });

  it('rejects swapped payloads (wrong transaction types)', () => {
    const { input, seed } = buildSubmission(SAMPLE_QSL_DATA);
    const swapped = {
      ...input,
      signedHashLockPayload: input.signedAggregatePayload,
      signedAggregatePayload: input.signedHashLockPayload,
    };
    expect(() => assertConsistentQslSubmission(swapped, seed)).toThrow('not a hash lock transaction');
  });

  it('rejects a hash lock that locks a different aggregate', () => {
    const first = buildSubmission(SAMPLE_QSL_DATA);
    const second = buildSubmission({ ...SAMPLE_QSL_DATA, band: '14MHz' });
    const mismatched = {
      ...first.input,
      signedHashLockPayload: second.input.signedHashLockPayload,
      hashLockTransactionHash: second.input.hashLockTransactionHash,
    };
    expect(() => assertConsistentQslSubmission(mismatched, first.seed)).toThrow(
      'does not lock aggregateTransactionHash',
    );
  });

  it('rejects payloads signed for a different network (generation hash seed)', () => {
    const { input } = buildSubmission(SAMPLE_QSL_DATA);
    expect(() => assertConsistentQslSubmission(input, Buffer.alloc(32))).toThrow(InvalidQslSubmissionError);
  });

  it('rejects a hash lock and aggregate from different signers', () => {
    const mine = buildSubmission(SAMPLE_QSL_DATA);
    // Someone else locks funds against *my* aggregate: hash and signature are both genuine.
    const facade = getFacade();
    const other = accountFromPrivateKey(facade, '3'.repeat(64));
    const foreignLock = buildHashLockTransaction({
      facade,
      senderKeyPair: other.keyPair,
      aggregateTransactionHash: mine.input.aggregateTransactionHash,
      currencyMosaicId: 0x72c0212e67a08bcen,
      lockedAmountMicroXym: 10_000_000n,
      durationBlocks: 5760n,
      feeMultiplier: 100n,
    });
    const mixed = {
      ...mine.input,
      signedHashLockPayload: foreignLock.payloadJson,
      hashLockTransactionHash: foreignLock.hash,
    };
    expect(() => assertConsistentQslSubmission(mixed, mine.seed)).toThrow('different signers');
  });

  it('rejects payloads not signed by the authenticated request signer', () => {
    const { input, seed } = buildSubmission(SAMPLE_QSL_DATA);
    expect(() => assertConsistentQslSubmission(input, seed, 'B'.repeat(64))).toThrow('authenticated request signer');
  });

  it('reports a truncated aggregate as an InvalidQslSubmissionError (HTTP 400), not an unmapped error', () => {
    const { input, seed } = buildSubmission(SAMPLE_QSL_DATA);
    const aggregateHex = (JSON.parse(input.signedAggregatePayload) as { payload: string }).payload;
    const truncated = Buffer.from(aggregateHex, 'hex').subarray(0, 150);
    truncated.writeUInt32LE(truncated.length, 0);
    const withTruncated = { ...input, signedAggregatePayload: JSON.stringify({ payload: truncated.toString('hex') }) };
    expect(() => assertConsistentQslSubmission(withTruncated, seed)).toThrow(InvalidQslSubmissionError);
  });

  it('rejects a payload that is not valid hex', () => {
    const { input, seed } = buildSubmission(SAMPLE_QSL_DATA);
    expect(() =>
      assertConsistentQslSubmission({ ...input, signedHashLockPayload: JSON.stringify({ payload: 'not-hex' }) }, seed),
    ).toThrow('signedHashLockPayload: payload must be');
  });
});
