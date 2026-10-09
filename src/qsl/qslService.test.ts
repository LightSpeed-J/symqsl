import { describe, expect, it } from 'vitest';
import { getFacade } from '../../client/facade.js';
import {
  accountFromPrivateKey,
  approvalWindowHours,
  buildHashLockTransaction,
  buildQslAggregateBonded,
} from '../../client/transactionBuilder.js';
import { encodeQslMessage } from './message.js';
import {
  InvalidQslSubmissionError,
  assertConsistentQslSubmission,
  extractQslData,
  type CreateQslCardInput,
  type SubmissionContext,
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
function buildSubmission(
  qslData: QslCardData,
  senderPrivateKey = '1'.repeat(64),
  { approvalHours = 47, durationBlocks = 5760n }: { approvalHours?: number; durationBlocks?: bigint } = {},
) {
  const facade = getFacade();
  const sender = accountFromPrivateKey(facade, senderPrivateKey);
  const recipient = accountFromPrivateKey(facade, '2'.repeat(64));
  const aggregate = buildQslAggregateBonded({
    facade,
    senderKeyPair: sender.keyPair,
    recipientPublicKeyHex: recipient.keyPair.publicKey.toString(),
    qslData,
    feeMultiplier: 100n,
    approvalHours,
  });
  const hashLock = buildHashLockTransaction({
    facade,
    senderKeyPair: sender.keyPair,
    aggregateTransactionHash: aggregate.hash,
    currencyMosaicId: 0x72c0212e67a08bcen,
    lockedAmountMicroXym: 10_000_000n,
    durationBlocks,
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
    context: {
      generationHashSeed: Buffer.from(facade.network.generationHashSeed.bytes),
      minFeeMultiplier: 100n,
      currencyMosaicId: 0x72c0212e67a08bcen,
      hashLockAmountMicroXym: 10_000_000n,
      hashLockDurationBlocks: durationBlocks,
      networkTimeMs: BigInt(facade.now().timestamp),
      limits: {
        maxTransactionLifetimeMs: 86_400_000n,
        maxBondedTransactionLifetimeMs: 172_800_000n,
        blockGenerationTargetMs: 30_000n,
      },
    } satisfies SubmissionContext,
    senderPublicKey: sender.keyPair.publicKey.toString(),
  };
}

describe('assertConsistentQslSubmission', () => {
  it('accepts a genuine client-built submission, with or without an expected signer', () => {
    const { input, context, senderPublicKey } = buildSubmission(SAMPLE_QSL_DATA);
    expect(() => assertConsistentQslSubmission(input, context)).not.toThrow();
    expect(() => assertConsistentQslSubmission(input, context, senderPublicKey.toLowerCase())).not.toThrow();
    // Hashes are case-insensitive hex, like everywhere else in the API.
    const lowercased = {
      ...input,
      aggregateTransactionHash: input.aggregateTransactionHash.toLowerCase(),
      hashLockTransactionHash: input.hashLockTransactionHash.toLowerCase(),
    };
    expect(() => assertConsistentQslSubmission(lowercased, context)).not.toThrow();
  });

  it('rejects claimed hashes that do not match the payloads', () => {
    const { input, context } = buildSubmission(SAMPLE_QSL_DATA);
    expect(() => assertConsistentQslSubmission({ ...input, hashLockTransactionHash: 'A'.repeat(64) }, context)).toThrow(
      'hashLockTransactionHash does not match',
    );
    expect(() =>
      assertConsistentQslSubmission({ ...input, aggregateTransactionHash: 'A'.repeat(64) }, context),
    ).toThrow('aggregateTransactionHash does not match');
  });

  it('rejects swapped payloads (wrong transaction types)', () => {
    const { input, context } = buildSubmission(SAMPLE_QSL_DATA);
    const swapped = {
      ...input,
      signedHashLockPayload: input.signedAggregatePayload,
      signedAggregatePayload: input.signedHashLockPayload,
    };
    expect(() => assertConsistentQslSubmission(swapped, context)).toThrow('not a hash lock transaction');
  });

  it('rejects a hash lock that locks a different aggregate', () => {
    const first = buildSubmission(SAMPLE_QSL_DATA);
    const second = buildSubmission({ ...SAMPLE_QSL_DATA, band: '14MHz' });
    const mismatched = {
      ...first.input,
      signedHashLockPayload: second.input.signedHashLockPayload,
      hashLockTransactionHash: second.input.hashLockTransactionHash,
    };
    expect(() => assertConsistentQslSubmission(mismatched, first.context)).toThrow(
      'does not lock aggregateTransactionHash',
    );
  });

  it('rejects payloads signed for a different network (generation hash seed)', () => {
    const { input, context } = buildSubmission(SAMPLE_QSL_DATA);
    // The hash commits to the seed too, so the hash check is the first to fail.
    expect(() => assertConsistentQslSubmission(input, { ...context, generationHashSeed: Buffer.alloc(32) })).toThrow(
      InvalidQslSubmissionError,
    );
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
    expect(() => assertConsistentQslSubmission(mixed, mine.context)).toThrow('different signers');
  });

  it('rejects payloads not signed by the authenticated request signer', () => {
    const { input, context } = buildSubmission(SAMPLE_QSL_DATA);
    expect(() => assertConsistentQslSubmission(input, context, 'B'.repeat(64))).toThrow('authenticated request signer');
  });

  it('reports a truncated aggregate as an InvalidQslSubmissionError (HTTP 400), not an unmapped error', () => {
    const { input, context } = buildSubmission(SAMPLE_QSL_DATA);
    const aggregateHex = (JSON.parse(input.signedAggregatePayload) as { payload: string }).payload;
    const truncated = Buffer.from(aggregateHex, 'hex').subarray(0, 150);
    truncated.writeUInt32LE(truncated.length, 0);
    const withTruncated = { ...input, signedAggregatePayload: JSON.stringify({ payload: truncated.toString('hex') }) };
    expect(() => assertConsistentQslSubmission(withTruncated, context)).toThrow(InvalidQslSubmissionError);
  });

  it('rejects a hash lock that does not match the advertised mosaic, amount, or duration', () => {
    const { input, context } = buildSubmission(SAMPLE_QSL_DATA);
    expect(() => assertConsistentQslSubmission(input, { ...context, currencyMosaicId: 1n })).toThrow(
      'does not lock the network currency mosaic',
    );
    expect(() => assertConsistentQslSubmission(input, { ...context, hashLockAmountMicroXym: 1n })).toThrow(
      'amount/duration do not match',
    );
    expect(() => assertConsistentQslSubmission(input, { ...context, hashLockDurationBlocks: 1n })).toThrow(
      'amount/duration do not match',
    );
  });

  it('rejects a hash lock whose fee is below the network minimum for its size (could sit unconfirmed holding a slot)', () => {
    // Built at multiplier 100; a network minimum of 101 makes it under-fee.
    const { input, context } = buildSubmission(SAMPLE_QSL_DATA);
    expect(() => assertConsistentQslSubmission(input, { ...context, minFeeMultiplier: 101n })).toThrow(
      'below the network minimum',
    );
  });

  describe("deadlines, measured against the node's network time (TODO-040)", () => {
    const HOUR = 3_600_000n;

    it('accepts a client-built submission when the client clock is somewhat fast or slow', () => {
      // The client keeps 1h back from both limits, the server only 10 minutes from the lock: a few
      // seconds to tens of minutes of skew in either direction must pass (regression for a High
      // where equal margins made any fast client clock fail).
      for (const durationBlocks of [5760n, 1440n]) {
        const hours = approvalWindowHours(durationBlocks, {
          maxApprovalWindowHours: 47,
          blockGenerationTargetSeconds: 30,
        });
        const { input, context } = buildSubmission(SAMPLE_QSL_DATA, undefined, {
          approvalHours: hours,
          durationBlocks,
        });
        for (const skewMs of [-30n * 60_000n, -5_000n, -500n, 0n, 5_000n, 30n * 60_000n]) {
          // skew < 0: the node is behind the client, i.e. the client clock is fast.
          expect(() =>
            assertConsistentQslSubmission(input, { ...context, networkTimeMs: context.networkTimeMs + skewMs }),
          ).not.toThrow();
        }
      }
    });

    it('rejects a client clock running fast enough to push the aggregate past the 48h network maximum', () => {
      const { input, context } = buildSubmission(SAMPLE_QSL_DATA);
      expect(() =>
        assertConsistentQslSubmission(input, { ...context, networkTimeMs: context.networkTimeMs - 2n * HOUR }),
      ).toThrow('between 1h and the network maximum');
    });

    it('rejects deadlines already in the past for the node (client clock running slow)', () => {
      const { input, context } = buildSubmission(SAMPLE_QSL_DATA);
      expect(() =>
        assertConsistentQslSubmission(input, { ...context, networkTimeMs: context.networkTimeMs + 3n * HOUR }),
      ).toThrow('signedHashLockPayload deadline is in the past');
    });

    it('rejects an approval window shorter than 1h', () => {
      // 1h of window at build time, 30 minutes of which have already passed by node time.
      const { input, context } = buildSubmission(SAMPLE_QSL_DATA, undefined, { approvalHours: 1 });
      expect(() =>
        assertConsistentQslSubmission(input, { ...context, networkTimeMs: context.networkTimeMs + HOUR / 2n }),
      ).toThrow('between 1h and the network maximum');
    });

    it('rejects a hash lock deadline more than the network maximum ahead', () => {
      const { input, context } = buildSubmission(SAMPLE_QSL_DATA);
      const limits = { ...context.limits, maxTransactionLifetimeMs: HOUR }; // the lock's 2h exceeds a 1h max
      expect(() => assertConsistentQslSubmission(input, { ...context, limits })).toThrow('beyond the network maximum');
    });

    it('uses the network-published bonded lifetime, not a hardcoded 48h', () => {
      const { input, context } = buildSubmission(SAMPLE_QSL_DATA);
      const limits = { ...context.limits, maxBondedTransactionLifetimeMs: 24n * HOUR }; // 47h window > 24h max
      expect(() => assertConsistentQslSubmission(input, { ...context, limits })).toThrow(
        'between 1h and the network maximum',
      );
    });

    it('rejects an aggregate deadline that outlasts the hash lock', () => {
      // 1440 blocks x 30s = 12h of lock, but 47h to approve.
      const { input, context } = buildSubmission(SAMPLE_QSL_DATA, undefined, { durationBlocks: 1440n });
      expect(() => assertConsistentQslSubmission(input, context)).toThrow(
        'at least 10 minutes before the hash lock nominally expires',
      );
    });
  });

  it('rejects a payload that is not valid hex', () => {
    const { input, context } = buildSubmission(SAMPLE_QSL_DATA);
    expect(() =>
      assertConsistentQslSubmission(
        { ...input, signedHashLockPayload: JSON.stringify({ payload: 'not-hex' }) },
        context,
      ),
    ).toThrow('signedHashLockPayload: payload must be');
  });
});
