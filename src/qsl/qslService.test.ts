import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../symbol/restClient.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../symbol/restClient.js')>()),
  getTransactionStatus: vi.fn(),
  getConfirmedTransaction: vi.fn(),
}));
// getQslCard also asks the node which network it is on (TODO-086: tests never reach the node).
vi.mock('../symbol/networkInfo.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../symbol/networkInfo.js')>()),
  getNetworkIdentifier: () => Promise.resolve('testnet'),
}));

const { getTransactionStatus, getConfirmedTransaction } = await import('../symbol/restClient.js');
const { createApp } = await import('../app.js');
import type { PublicKey } from 'symbol-sdk';
import { SymbolFacade, models as sc, type Address } from 'symbol-sdk/symbol';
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
  NotAQslCardError,
  extractConfirmedQslCard,
  type CreateQslCardInput,
  type SubmissionContext,
} from './qslService.js';
import type { QslCardData } from './types.js';

const SAMPLE_QSL_DATA: QslCardData = {
  fromCallsign: 'QA1ZZZ',
  toCallsign: 'QA2YYY',
  qsoDateTimeUtc: '2026-09-12T10:00:00Z',
  band: '7MHz',
  mode: 'CW',
  rstSent: '599',
  rstReceived: '599',
};

const ISSUER = accountFromPrivateKey(getFacade(), '1'.repeat(64));
const APPROVER = accountFromPrivateKey(getFacade(), '2'.repeat(64));
const OTHER = accountFromPrivateKey(getFacade(), '3'.repeat(64));

function addressHexOf(account: ReturnType<typeof accountFromPrivateKey>): string {
  const address = getFacade().network.publicKeyToAddress(account.publicKey) as { bytes: Uint8Array };
  return Buffer.from(address.bytes).toString('hex').toUpperCase();
}

type EmbeddedFixture = Record<string, unknown>;

/**
 * Builds a fixture matching the Symbol REST Gateway's confirmed-transaction JSON for an aggregate
 * shaped like `client/transactionBuilder.ts`'s `createQslAggregate`: the QSL data transfer
 * (issuer -> approver, with the message) and the approver's zero-value acknowledgement (approver ->
 * issuer, no `message` field at all — assumed to match the real gateway, pending live check (11) in
 * TODO-002). `edit` lets a test forge variations.
 */
function confirmedAggregateFixture(
  qslData: QslCardData,
  edit: (parts: { aggregate: Record<string, unknown>; data: EmbeddedFixture; ack: EmbeddedFixture }) => void = () =>
    undefined,
): Record<string, unknown> {
  const data: EmbeddedFixture = {
    type: 16724,
    signerPublicKey: ISSUER.publicKey.toString(),
    recipientAddress: addressHexOf(APPROVER),
    network: 152,
    message: Buffer.from(encodeQslMessage(qslData)).toString('hex').toUpperCase(),
    mosaics: [],
  };
  const ack: EmbeddedFixture = {
    type: 16724,
    signerPublicKey: APPROVER.publicKey.toString(),
    network: 152,
    recipientAddress: addressHexOf(ISSUER),
    mosaics: [],
  };
  const aggregate: Record<string, unknown> = {
    type: 16961,
    network: 152,
    signerPublicKey: ISSUER.publicKey.toString(),
  };
  edit({ aggregate, data, ack });
  aggregate.transactions ??= [{ transaction: data }, { transaction: ack }];
  return { transaction: aggregate };
}

describe('extractConfirmedQslCard', () => {
  it('decodes a genuine card and reports both accounts', () => {
    const fixture = confirmedAggregateFixture(SAMPLE_QSL_DATA);
    expect(extractConfirmedQslCard(fixture, 'testnet')).toEqual({
      network: 'testnet',
      data: SAMPLE_QSL_DATA,
      messageHex: Buffer.from(encodeQslMessage(SAMPLE_QSL_DATA)).toString('hex').toUpperCase(),
      issuerPublicKey: ISSUER.publicKey.toString(),
      approverPublicKey: APPROVER.publicKey.toString(),
    });
  });

  it('returns the signed fee, deadline and both signatures for a reader to check (TODO-072)', () => {
    const cosignature = (publicKey: string, digit: string) => ({
      version: '0',
      signerPublicKey: publicKey,
      signature: digit.repeat(128),
    });
    const fixture = confirmedAggregateFixture(SAMPLE_QSL_DATA, ({ aggregate }) => {
      aggregate.signature = 'a'.repeat(128);
      aggregate.maxFee = '62400';
      aggregate.deadline = '127629811496';
      aggregate.cosignatures = [
        cosignature(ISSUER.publicKey.toString(), 'c'),
        cosignature(APPROVER.publicKey.toString().toLowerCase(), 'b'),
      ];
    });
    expect(extractConfirmedQslCard(fixture, 'testnet')).toMatchObject({
      issuerSignature: 'A'.repeat(128),
      approverSignature: 'B'.repeat(128),
      maxFee: '62400',
      deadline: '127629811496',
    });
  });

  it('leaves out signed fields the node gave in another form, without failing the lookup', () => {
    for (const cosignatures of [undefined, {}, [null], [{ signerPublicKey: ISSUER.publicKey.toString() }]]) {
      const fixture = confirmedAggregateFixture(SAMPLE_QSL_DATA, ({ aggregate }) => {
        Object.assign(aggregate, { signature: 'xyz', maxFee: 62400, deadline: '-1', cosignatures });
      });
      const card = extractConfirmedQslCard(fixture, 'testnet');
      for (const field of ['issuerSignature', 'approverSignature', 'maxFee', 'deadline']) {
        expect(card).not.toHaveProperty(field);
      }
    }
  });

  it('works regardless of which position the message-bearing transfer is in', () => {
    const fixture = confirmedAggregateFixture(SAMPLE_QSL_DATA, ({ aggregate, data, ack }) => {
      aggregate.transactions = [{ transaction: ack }, { transaction: data }];
    });
    expect(extractConfirmedQslCard(fixture, 'testnet').data).toEqual(SAMPLE_QSL_DATA);
  });

  it('accepts base32 recipient addresses as well as raw hex', () => {
    const facade = getFacade();
    const fixture = confirmedAggregateFixture(SAMPLE_QSL_DATA, ({ data, ack }) => {
      data.recipientAddress = (facade.network.publicKeyToAddress(APPROVER.publicKey) as Address).toString();
      ack.recipientAddress = (facade.network.publicKeyToAddress(ISSUER.publicKey) as Address).toString();
    });
    expect(extractConfirmedQslCard(fixture, 'testnet').data).toEqual(SAMPLE_QSL_DATA);
  });

  const forgeries: [string, Parameters<typeof confirmedAggregateFixture>[1], string][] = [
    [
      'a single account confirming an aggregate complete',
      ({ aggregate }) => (aggregate.type = 16705),
      'not an aggregate bonded transaction',
    ],
    [
      'only the message-bearing transfer',
      ({ aggregate, data }) => (aggregate.transactions = [{ transaction: data }]),
      '1 embedded transactions',
    ],
    [
      'a third embedded transaction',
      ({ aggregate, data, ack }) =>
        (aggregate.transactions = [{ transaction: data }, { transaction: ack }, { transaction: ack }]),
      '3 embedded transactions',
    ],
    ['no message anywhere', ({ data }) => delete data.message, '0 embedded transfers with a message'],
    [
      'a message on both transfers',
      ({ data, ack }) => (ack.message = data.message),
      '2 embedded transfers with a message',
    ],
    [
      'the issuer signing the acknowledgement too',
      ({ ack }) => {
        ack.signerPublicKey = ISSUER.publicKey.toString();
        ack.recipientAddress = addressHexOf(ISSUER);
      },
      'not signed by a second account',
    ],
    [
      'the QSL data transfer signed by someone other than the aggregate signer',
      ({ data }) => (data.signerPublicKey = OTHER.publicKey.toString()),
      'not signed by the issuer',
    ],
    [
      'the QSL data sent to a third account',
      ({ data }) => (data.recipientAddress = addressHexOf(OTHER)),
      'not addressed to the approving account',
    ],
    [
      'the acknowledgement sent to a third account',
      ({ ack }) => (ack.recipientAddress = addressHexOf(OTHER)),
      'not addressed to the issuer',
    ],
    ['an embedded transaction that is not a transfer', ({ ack }) => (ack.type = 16712), 'not a transfer'],
    [
      'a transfer that moves mosaics',
      ({ ack }) => (ack.mosaics = [{ id: '72C0212E67A08BCE', amount: '1000000' }]),
      'moves mosaics',
    ],
    [
      'a message that is not JSON',
      ({ data }) => (data.message = '00' + Buffer.from('{').toString('hex')),
      'not QSL card data',
    ],
    [
      'a JSON message that is not an object',
      ({ data }) => (data.message = '00' + Buffer.from('42').toString('hex')),
      'not QSL card data',
    ],
    [
      'a JSON object missing required fields',
      ({ data }) => (data.message = '00' + Buffer.from('{"fromCallsign":"QA1ZZZ"}').toString('hex')),
      'not QSL card data',
    ],
    ['an aggregate on another network', ({ aggregate }) => (aggregate.network = 104), 'not a testnet transaction'],
    ['an aggregate without a network', ({ aggregate }) => delete aggregate.network, 'not a testnet transaction'],
    [
      'an embedded transfer on another network',
      ({ ack }) => (ack.network = 104),
      'an embedded transfer is not a testnet transaction',
    ],
    ['the QSL data transfer on another network', ({ data }) => (data.network = 104), 'not a testnet transaction'],
    ['an embedded transfer without a network', ({ ack }) => delete ack.network, 'not a testnet transaction'],
    [
      'addresses of another network',
      ({ data, ack }) => {
        data.recipientAddress = '68' + (data.recipientAddress as string).slice(2);
        ack.recipientAddress = '68' + (ack.recipientAddress as string).slice(2);
      },
      'not addressed to the approving account',
    ],
    [
      'a message with a non-hex digit',
      ({ data }) => (data.message = (data.message as string) + 'ZZ'),
      'the message is not hex',
    ],
    [
      'a malformed recipient address',
      ({ data }) => (data.recipientAddress = 'not-an-address'),
      'malformed recipient address',
    ],
  ];
  it.each(forgeries)('rejects %s with NotAQslCardError (409)', (_name, edit, reason) => {
    const fixture = confirmedAggregateFixture(SAMPLE_QSL_DATA, edit);
    expect(() => extractConfirmedQslCard(fixture, 'testnet')).toThrow(NotAQslCardError);
    expect(() => extractConfirmedQslCard(fixture, 'testnet')).toThrow(reason);
  });
});

describe('GET /qsl/:hash (confirmed)', () => {
  async function lookUp(confirmed: Record<string, unknown>) {
    vi.mocked(getTransactionStatus).mockResolvedValue({ group: 'confirmed', height: '42' } as never);
    vi.mocked(getConfirmedTransaction).mockResolvedValue(confirmed);
    const server = createApp({ accountRegistryDbPath: ':memory:' }).listen(0);
    try {
      const { port } = server.address() as AddressInfo;
      const response = await fetch(`http://127.0.0.1:${port}/qsl/${'a'.repeat(64)}`);
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    } finally {
      server.close();
    }
  }

  it('reports a genuine card as approved, with both accounts', async () => {
    const { status, body } = await lookUp(confirmedAggregateFixture(SAMPLE_QSL_DATA));
    expect(status).toBe(200);
    expect(body).toMatchObject({
      state: 'approved',
      confirmedAtHeight: '42',
      data: SAMPLE_QSL_DATA,
      issuerPublicKey: ISSUER.publicKey.toString(),
      approverPublicKey: APPROVER.publicKey.toString(),
    });
  });

  it('answers 409 rather than "approved" for a single-signer forgery', async () => {
    const forged = confirmedAggregateFixture(SAMPLE_QSL_DATA, ({ aggregate }) => (aggregate.type = 16705));
    const { status, body } = await lookUp(forged);
    expect(status).toBe(409);
    expect(body.state).toBeUndefined();
  });
});

/** Builds a genuine submission exactly as `client/cli.ts`'s `create` does. */
function buildSubmission(
  qslData: QslCardData,
  senderPrivateKey = '1'.repeat(64),
  {
    approvalHours = 47,
    durationBlocks = 5760n,
    aggregateFeeMultiplier = 100n,
  }: { approvalHours?: number; durationBlocks?: bigint; aggregateFeeMultiplier?: bigint } = {},
) {
  const facade = getFacade();
  const sender = accountFromPrivateKey(facade, senderPrivateKey);
  const recipient = accountFromPrivateKey(facade, '2'.repeat(64));
  const aggregate = buildQslAggregateBonded({
    facade,
    senderKeyPair: sender.keyPair,
    recipientPublicKeyHex: recipient.keyPair.publicKey.toString(),
    qslData,
    feeMultiplier: aggregateFeeMultiplier,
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
      maxMessageSize: 1024,
      network: 'testnet',
      hashLockConfirmed: false,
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

  describe('aggregate shape, message size and fee, which the node would only judge after the lock confirmed (TODO-037)', () => {
    /** Re-signs a submission whose aggregate carries the given embedded transfers instead of a QSL card's. */
    function submissionWithEmbedded(
      describeEmbedded: (parties: { sender: PublicKey; recipient: PublicKey }) => Record<string, unknown>[],
      {
        fee = 1_000_000n,
        tweak = () => undefined,
      }: { fee?: bigint; tweak?: (embedded: { version: number; network: unknown }[]) => void } = {},
    ) {
      const facade = getFacade();
      const sender = accountFromPrivateKey(facade, '1'.repeat(64));
      const recipient = accountFromPrivateKey(facade, '2'.repeat(64));
      const embedded = describeEmbedded({
        sender: sender.keyPair.publicKey,
        recipient: recipient.keyPair.publicKey,
      }).map((descriptor) => facade.transactionFactory.createEmbedded(descriptor));
      // Lets a test alter header fields before the transactions hash is computed and signed.
      tweak(embedded);
      const aggregate = facade.transactionFactory.create({
        type: 'aggregate_bonded_transaction_v3',
        signerPublicKey: sender.keyPair.publicKey,
        fee,
        deadline: facade.now().addHours(47).timestamp,
        transactionsHash: SymbolFacade.hashEmbeddedTransactions(embedded),
        transactions: embedded,
      });
      const signedAggregatePayload = facade.transactionFactory.static.attachSignature(
        aggregate,
        facade.signTransaction(sender.keyPair, aggregate),
      );
      const aggregateHash = facade.hashTransaction(aggregate).toString();
      const hashLock = buildHashLockTransaction({
        facade,
        senderKeyPair: sender.keyPair,
        aggregateTransactionHash: aggregateHash,
        currencyMosaicId: 0x72c0212e67a08bcen,
        lockedAmountMicroXym: 10_000_000n,
        durationBlocks: 5760n,
        feeMultiplier: 100n,
      });
      const { context } = buildSubmission(SAMPLE_QSL_DATA);
      return {
        context,
        input: {
          signedHashLockPayload: hashLock.payloadJson,
          signedAggregatePayload,
          aggregateTransactionHash: aggregateHash,
          hashLockTransactionHash: hashLock.hash,
        } satisfies CreateQslCardInput,
      };
    }
    const addressOf = (publicKey: PublicKey) => getFacade().network.publicKeyToAddress(publicKey) as Address;
    const message = encodeQslMessage(SAMPLE_QSL_DATA);

    it('rejects a QSL message over the network maximum', () => {
      const { input, context } = buildSubmission({ ...SAMPLE_QSL_DATA, comment: 'x'.repeat(200) });
      expect(() => assertConsistentQslSubmission(input, { ...context, maxMessageSize: 100 })).toThrow(
        /QSL message is \d+ bytes; the network accepts 1 to 100/,
      );
      expect(() => assertConsistentQslSubmission(input, context)).not.toThrow();
    });

    it('rejects an aggregate whose fee is below the network minimum for its size', () => {
      const { input, context } = buildSubmission(SAMPLE_QSL_DATA, undefined, { aggregateFeeMultiplier: 50n });
      expect(() => assertConsistentQslSubmission(input, context)).toThrow(
        'signedAggregatePayload fee is below the network minimum',
      );
    });

    it('rejects a card addressed to its own issuer (A7)', () => {
      const { input, context } = submissionWithEmbedded(({ sender }) => [
        { type: 'transfer_transaction_v1', signerPublicKey: sender, recipientAddress: addressOf(sender), message },
        { type: 'transfer_transaction_v1', signerPublicKey: sender, recipientAddress: addressOf(sender), mosaics: [] },
      ]);
      expect(() => assertConsistentQslSubmission(input, context)).toThrow('addressed to its own issuer');
    });

    it('rejects an aggregate with a third embedded transfer', () => {
      const { input, context } = submissionWithEmbedded(({ sender, recipient }) => [
        { type: 'transfer_transaction_v1', signerPublicKey: sender, recipientAddress: addressOf(recipient), message },
        { type: 'transfer_transaction_v1', signerPublicKey: recipient, recipientAddress: addressOf(sender) },
        { type: 'transfer_transaction_v1', signerPublicKey: recipient, recipientAddress: addressOf(sender) },
      ]);
      expect(() => assertConsistentQslSubmission(input, context)).toThrow('expected two mosaic-free transfers');
    });

    it("rejects an aggregate fee that covers its size but not the approver's cosignature (TODO-033)", () => {
      const describe = ({ sender, recipient }: { sender: PublicKey; recipient: PublicKey }) => [
        { type: 'transfer_transaction_v1', signerPublicKey: sender, recipientAddress: addressOf(recipient), message },
        { type: 'transfer_transaction_v1', signerPublicKey: recipient, recipientAddress: addressOf(sender) },
      ];
      const probe = submissionWithEmbedded(describe);
      const size = BigInt(
        Buffer.from((JSON.parse(probe.input.signedAggregatePayload) as { payload: string }).payload, 'hex').length,
      );
      const withoutCosignature = submissionWithEmbedded(describe, { fee: size * 100n });
      expect(() => assertConsistentQslSubmission(withoutCosignature.input, withoutCosignature.context)).toThrow(
        "including the approver's cosignature",
      );
      const withCosignature = submissionWithEmbedded(describe, { fee: (size + 104n) * 100n });
      expect(() => assertConsistentQslSubmission(withCosignature.input, withCosignature.context)).not.toThrow();
    });

    it('rejects embedded bytes swapped in after signing (they no longer match the signed transactions hash)', () => {
      const { input, context } = buildSubmission(SAMPLE_QSL_DATA);
      const payload = JSON.parse(input.signedAggregatePayload) as { payload: string };
      const bytes = Buffer.from(payload.payload, 'hex');
      // Flip one byte of the QSL message (the hash and signature cover only the aggregate header).
      bytes[bytes.length - 20] ^= 0x01;
      const tampered = { ...input, signedAggregatePayload: JSON.stringify({ payload: bytes.toString('hex') }) };
      expect(() => assertConsistentQslSubmission(tampered, context)).toThrow(
        'do not match the signed transactions hash',
      );
    });

    it('rejects cosignature bytes appended to a fresh submission', () => {
      const { input, context } = buildSubmission(SAMPLE_QSL_DATA);
      const payload = JSON.parse(input.signedAggregatePayload) as { payload: string };
      const bytes = Buffer.concat([Buffer.from(payload.payload, 'hex'), Buffer.alloc(104)]);
      bytes.writeUInt32LE(bytes.length, 0);
      const padded = { ...input, signedAggregatePayload: JSON.stringify({ payload: bytes.toString('hex') }) };
      // A low minimum fee so the larger size does not trip the fee check first.
      expect(() => assertConsistentQslSubmission(padded, { ...context, minFeeMultiplier: 1n })).toThrow(
        'no cosignatures expected yet',
      );
    });

    it("rejects a submission for another network than the server's node", () => {
      const { input, context } = buildSubmission(SAMPLE_QSL_DATA);
      expect(() => assertConsistentQslSubmission(input, { ...context, network: 'mainnet' })).toThrow(
        "not for this server's network (mainnet)",
      );
    });

    const qslShape = ({ sender, recipient }: { sender: PublicKey; recipient: PublicKey }) => [
      { type: 'transfer_transaction_v1', signerPublicKey: sender, recipientAddress: addressOf(recipient), message },
      { type: 'transfer_transaction_v1', signerPublicKey: recipient, recipientAddress: addressOf(sender) },
    ];

    it('accepts a correctly signed QSL shape built directly with the SDK (control for the tweaks below)', () => {
      const { input, context } = submissionWithEmbedded(qslShape);
      expect(() => assertConsistentQslSubmission(input, context)).not.toThrow();
    });

    it('rejects an embedded transfer that is not version 1', () => {
      const { input, context } = submissionWithEmbedded(qslShape, { tweak: (embedded) => (embedded[1].version = 2) });
      expect(() => assertConsistentQslSubmission(input, context)).toThrow('must be version 1');
    });

    it('rejects an embedded transfer whose header names another network', () => {
      const { input, context } = submissionWithEmbedded(qslShape, {
        tweak: (embedded) => (embedded[0].network = sc.NetworkType.MAINNET),
      });
      expect(() => assertConsistentQslSubmission(input, context)).toThrow("on this server's network");
    });

    it('rejects recipient addresses on another network', () => {
      const mainnetAddressOf = (publicKey: PublicKey) =>
        getFacade('mainnet').network.publicKeyToAddress(publicKey) as Address;
      const { input, context } = submissionWithEmbedded(({ sender, recipient }) => [
        {
          type: 'transfer_transaction_v1',
          signerPublicKey: sender,
          recipientAddress: mainnetAddressOf(recipient),
          message,
        },
        { type: 'transfer_transaction_v1', signerPublicKey: recipient, recipientAddress: mainnetAddressOf(sender) },
      ]);
      expect(() => assertConsistentQslSubmission(input, context)).toThrow('transfer recipients do not match');
    });

    it('rejects QSL data sent to someone other than the acknowledging station', () => {
      const { input, context } = submissionWithEmbedded(({ sender, recipient }) => [
        { type: 'transfer_transaction_v1', signerPublicKey: sender, recipientAddress: addressOf(sender), message },
        { type: 'transfer_transaction_v1', signerPublicKey: recipient, recipientAddress: addressOf(sender) },
      ]);
      expect(() => assertConsistentQslSubmission(input, context)).toThrow('transfer recipients do not match');
    });
  });

  describe('resubmission after a failed aggregate relay (TODO-036)', () => {
    it('accepts a resubmission whose hash lock is confirmed even though its 2h deadline has passed', () => {
      const { input, context } = buildSubmission(SAMPLE_QSL_DATA);
      const later = { ...context, networkTimeMs: context.networkTimeMs + 3n * 3_600_000n };
      expect(() => assertConsistentQslSubmission(input, later)).toThrow('signedHashLockPayload deadline');
      expect(() => assertConsistentQslSubmission(input, { ...later, hashLockConfirmed: true })).not.toThrow();
    });

    it("accepts a confirmed lock even if this server's lock parameters or today's minimum fee differ (recovery via another server)", () => {
      const { input, context } = buildSubmission(SAMPLE_QSL_DATA);
      const otherServer = { ...context, hashLockAmountMicroXym: 20_000_000n, minFeeMultiplier: 100n };
      expect(() => assertConsistentQslSubmission(input, otherServer)).toThrow('amount/duration');
      expect(() => assertConsistentQslSubmission(input, { ...otherServer, hashLockConfirmed: true })).not.toThrow();
    });

    it('still refuses a resubmission less than 1h before the approval deadline', () => {
      const { input, context } = buildSubmission(SAMPLE_QSL_DATA);
      const late = {
        ...context,
        networkTimeMs: context.networkTimeMs + 46n * 3_600_000n + 1_800_000n,
        hashLockConfirmed: true,
      };
      expect(() => assertConsistentQslSubmission(input, late)).toThrow('between 1h and the network maximum');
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
