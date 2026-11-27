import { describe, expect, it } from 'vitest';
import { SymbolFacade, SymbolTransactionFactory, models as sc } from 'symbol-sdk/symbol';
import type { Address } from 'symbol-sdk/symbol';
import { encodeQslMessage } from '../src/qsl/message.js';
import type { QslCardData } from '../src/qsl/types.js';
import { getFacade } from './facade.js';
import { accountFromPrivateKey, approvalWindowHours, buildQslAggregateBonded } from './transactionBuilder.js';
import { verifyPendingQslCard, type PendingQslCardFields } from './qslCard.js';

const SENDER_PRIVATE_KEY = '1'.repeat(64);
const RECIPIENT_PRIVATE_KEY = '2'.repeat(64);

const SAMPLE_QSL_DATA: QslCardData = {
  fromCallsign: 'JA1ZZZ',
  toCallsign: 'JA2YYY',
  qsoDateTimeUtc: '2026-09-12T10:00:00Z',
  band: '7MHz',
  mode: 'CW',
  rstSent: '599',
  rstReceived: '599',
};

interface DeserializedEmbedded {
  signerPublicKey: string;
  message: string;
  mosaics: unknown[];
}

describe('buildQslAggregateBonded', () => {
  it('embeds the QSL data transfer (signed by the sender) and a zero-value acknowledgement transfer signed by the recipient', () => {
    // This is a structural regression test for a Critical security finding (security-critic,
    // 2026-09-13): a single sender-signed transfer has no required cosigner beyond the sender, who
    // already signs the aggregate itself — Symbol derives required cosigners from embedded
    // transactions' signers, not from recipient addresses. Without the second, recipient-signed
    // transaction below, the aggregate could confirm the moment the hash lock clears, without the
    // named contact ever consenting, making the "approval" step purely cosmetic.
    const facade = getFacade();
    const sender = accountFromPrivateKey(facade, SENDER_PRIVATE_KEY);
    const recipient = accountFromPrivateKey(facade, RECIPIENT_PRIVATE_KEY);

    const built = buildQslAggregateBonded({
      facade,
      senderKeyPair: sender.keyPair,
      recipientPublicKeyHex: recipient.keyPair.publicKey.toString(),
      qslData: SAMPLE_QSL_DATA,
      feeMultiplier: 100n,
      approvalHours: 47,
    });

    const { payload } = JSON.parse(built.payloadJson) as { payload: string };
    const deserialized = SymbolTransactionFactory.deserialize(
      Uint8Array.from(Buffer.from(payload, 'hex')),
    ) as sc.AggregateBondedTransactionV3;
    // `AggregateBondedTransactionV3.transactions` is declared `any[]` in the SDK's own types (a
    // known symbol-sdk looseness, see CLAUDE.md) — cast to the properly-typed base class first, so
    // `.toJson()` (declared `toJson(): object`) isn't itself an unsafe `any` call.
    const embeddedTransactions = deserialized.transactions as sc.EmbeddedTransaction[];
    const embedded = embeddedTransactions.map((transaction) => transaction.toJson() as unknown as DeserializedEmbedded);

    expect(embedded).toHaveLength(2);
    const [qslDataTransfer, acknowledgementTransfer] = embedded;

    expect(qslDataTransfer.signerPublicKey).toBe(sender.keyPair.publicKey.toString());
    expect(qslDataTransfer.message).not.toBe('');

    expect(acknowledgementTransfer.signerPublicKey).toBe(recipient.keyPair.publicKey.toString());
    expect(acknowledgementTransfer.message).toBe('');
    expect(acknowledgementTransfer.mosaics).toEqual([]);
  });

  it("refuses a card addressed to the issuer's own key (it could never be a two-party card)", () => {
    const facade = getFacade();
    const sender = accountFromPrivateKey(facade, SENDER_PRIVATE_KEY);
    expect(() =>
      buildQslAggregateBonded({
        facade,
        senderKeyPair: sender.keyPair,
        recipientPublicKeyHex: sender.keyPair.publicKey.toString().toLowerCase(),
        qslData: SAMPLE_QSL_DATA,
        feeMultiplier: 100n,
        approvalHours: 47,
      }),
    ).toThrow("the issuer's own");
  });

  it("builds for mainnet too, with mainnet's network byte, when given the mainnet facade", () => {
    const facade = getFacade('mainnet');
    const sender = accountFromPrivateKey(facade, SENDER_PRIVATE_KEY);
    const recipient = accountFromPrivateKey(facade, RECIPIENT_PRIVATE_KEY);
    const built = buildQslAggregateBonded({
      facade,
      senderKeyPair: sender.keyPair,
      recipientPublicKeyHex: recipient.keyPair.publicKey.toString(),
      qslData: SAMPLE_QSL_DATA,
      feeMultiplier: 100n,
      approvalHours: 47,
    });
    // The transaction header's network byte (offset 109: size, reserved, signature, signer, reserved,
    // version): 0x68 for mainnet, 0x98 for testnet; the embedded transfers carry it too (offset 45
    // in each embedded header: size, reserved, signer, reserved, version).
    const payload = Buffer.from((JSON.parse(built.payloadJson) as { payload: string }).payload, 'hex');
    expect(payload[109]).toBe(0x68);
    const firstEmbedded = 108 + 20 + 32 + 4 + 4;
    expect(payload[firstEmbedded + 45]).toBe(0x68);
    // The first transfer's recipient (right after its 48-byte embedded header) is the mainnet address.
    const recipientAddress = facade.network.publicKeyToAddress(recipient.keyPair.publicKey) as Address;
    expect(recipientAddress.toString()).toMatch(/^N/);
    expect(payload.subarray(firstEmbedded + 48, firstEmbedded + 48 + 24)).toEqual(Buffer.from(recipientAddress.bytes));
  });
});

describe('accountFromPrivateKey', () => {
  it('rejects a malformed private key with a generic message, not the SDK own exception', () => {
    // Regression test for a Medium security finding (security-critic, 2026-09-13): symbol-sdk's
    // own `PrivateKey` constructor includes a fragment of the offending input in its error message,
    // which would otherwise leak into terminal output via `cli.ts`'s top-level `main().catch`.
    const facade = getFacade();
    const malformedKey = 'not-a-valid-hex-private-key';

    let thrown: unknown;
    try {
      accountFromPrivateKey(facade, malformedKey);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe('Invalid private key format');
    expect((thrown as Error).message).not.toContain(malformedKey);
  });
});

/** Extracts what `GET /qsl/:hash/pending` would report from a signed aggregate payload. */
function pendingFieldsOf(payloadJson: string, hash: string): PendingQslCardFields {
  const { payload } = JSON.parse(payloadJson) as { payload: string };
  const aggregate = SymbolTransactionFactory.deserialize(
    Uint8Array.from(Buffer.from(payload, 'hex')),
  ) as sc.AggregateBondedTransactionV3;
  const embedded = (aggregate.transactions as sc.EmbeddedTransaction[]).map(
    (transaction) => transaction.toJson() as unknown as DeserializedEmbedded,
  );
  const withMessage = embedded.find((transaction) => transaction.message !== '');
  return {
    aggregateTransactionHash: hash,
    signerPublicKey: aggregate.signerPublicKey.toString(),
    signature: aggregate.signature.toString(),
    maxFee: aggregate.fee.value.toString(),
    deadline: aggregate.deadline.value.toString(),
    message: withMessage!.message,
  };
}

describe('verifyPendingQslCard (risk R9 / TODO-032)', () => {
  const facade = getFacade();
  const sender = accountFromPrivateKey(facade, SENDER_PRIVATE_KEY);
  const recipient = accountFromPrivateKey(facade, RECIPIENT_PRIVATE_KEY);

  function genuine() {
    const built = buildQslAggregateBonded({
      facade,
      senderKeyPair: sender.keyPair,
      recipientPublicKeyHex: recipient.keyPair.publicKey.toString(),
      qslData: SAMPLE_QSL_DATA,
      feeMultiplier: 100n,
      approvalHours: 47,
    });
    return { built, fields: pendingFieldsOf(built.payloadJson, built.hash) };
  }

  it('accepts a genuine QSL card addressed to the approver, returning its exact message bytes', () => {
    const { built, fields } = genuine();
    const result = verifyPendingQslCard({
      facade,
      aggregateTransactionHash: built.hash,
      cosignerPublicKey: recipient.keyPair.publicKey,
      fields,
    });
    expect(result).toEqual({ ok: true, message: encodeQslMessage(SAMPLE_QSL_DATA) });
  });

  it("rejects an aggregate that hides a transfer out of the approver's account next to the QSL data", () => {
    // The attack R9 describes: same QSL transfer and acknowledgement, plus a third embedded transfer
    // signed by the *approver* moving funds to the issuing station. Its approver-facing fields
    // (signer, message, fee, deadline, signature) look exactly like a normal QSL card's.
    const recipientAddress = facade.network.publicKeyToAddress(recipient.keyPair.publicKey) as Address;
    const senderAddress = facade.network.publicKeyToAddress(sender.keyPair.publicKey) as Address;
    const embedded = [
      facade.transactionFactory.createEmbedded({
        type: 'transfer_transaction_v1',
        signerPublicKey: sender.keyPair.publicKey,
        recipientAddress,
        message: encodeQslMessage(SAMPLE_QSL_DATA),
      }),
      facade.transactionFactory.createEmbedded({
        type: 'transfer_transaction_v1',
        signerPublicKey: recipient.keyPair.publicKey,
        recipientAddress: senderAddress,
        mosaics: [],
      }),
      facade.transactionFactory.createEmbedded({
        type: 'transfer_transaction_v1',
        signerPublicKey: recipient.keyPair.publicKey,
        recipientAddress: senderAddress,
        mosaics: [{ mosaicId: 0x72c0212e67a08bcen, amount: 1_000_000_000n }],
      }),
    ];
    const aggregate = facade.transactionFactory.create({
      type: 'aggregate_bonded_transaction_v3',
      signerPublicKey: sender.keyPair.publicKey,
      fee: 100_000n,
      deadline: facade.now().addHours(2).timestamp,
      transactionsHash: SymbolFacade.hashEmbeddedTransactions(embedded),
      transactions: embedded,
    });
    const signature = facade.signTransaction(sender.keyPair, aggregate);
    const payloadJson = facade.transactionFactory.static.attachSignature(aggregate, signature);
    const hash = facade.hashTransaction(aggregate).toString();

    const result = verifyPendingQslCard({
      facade,
      aggregateTransactionHash: hash,
      cosignerPublicKey: recipient.keyPair.publicKey,
      fields: pendingFieldsOf(payloadJson, hash),
    });
    expect(result).toMatchObject({ ok: false, reason: expect.stringContaining('not exactly a QSL card') as unknown });
  });

  /** Signs an aggregate of `type` with exactly `embedded`, as a malicious issuer would. */
  function signedAggregate(type: string, embedded: sc.EmbeddedTransaction[]) {
    const aggregate = facade.transactionFactory.create({
      type,
      signerPublicKey: sender.keyPair.publicKey,
      fee: 100_000n,
      deadline: facade.now().addHours(2).timestamp,
      transactionsHash: SymbolFacade.hashEmbeddedTransactions(embedded),
      transactions: embedded,
    });
    const signature = facade.signTransaction(sender.keyPair, aggregate);
    const payloadJson = facade.transactionFactory.static.attachSignature(aggregate, signature);
    const hash = facade.hashTransaction(aggregate).toString();
    return { hash, fields: pendingFieldsOf(payloadJson, hash) };
  }

  function qslTransfer() {
    return facade.transactionFactory.createEmbedded({
      type: 'transfer_transaction_v1',
      signerPublicKey: sender.keyPair.publicKey,
      recipientAddress: facade.network.publicKeyToAddress(recipient.keyPair.publicKey) as Address,
      message: encodeQslMessage(SAMPLE_QSL_DATA),
    });
  }

  it('rejects a two-transfer aggregate whose acknowledgement moves funds (passes the server shape check)', () => {
    // Exactly 2 embedded transactions with exactly 1 message: GET /qsl/:hash/pending would relay it,
    // so only the client rebuild stands between the approver and losing 1000 XYM here.
    const draining = facade.transactionFactory.createEmbedded({
      type: 'transfer_transaction_v1',
      signerPublicKey: recipient.keyPair.publicKey,
      recipientAddress: facade.network.publicKeyToAddress(sender.keyPair.publicKey) as Address,
      mosaics: [{ mosaicId: 0x72c0212e67a08bcen, amount: 1_000_000_000n }],
    });
    const { hash, fields } = signedAggregate('aggregate_bonded_transaction_v3', [qslTransfer(), draining]);
    const result = verifyPendingQslCard({
      facade,
      aggregateTransactionHash: hash,
      cosignerPublicKey: recipient.keyPair.publicKey,
      fields,
    });
    expect(result).toMatchObject({ ok: false, reason: expect.stringContaining('not exactly a QSL card') as unknown });
  });

  it('rejects the exact QSL contents wrapped in a different aggregate type or version', () => {
    const acknowledgement = () =>
      facade.transactionFactory.createEmbedded({
        type: 'transfer_transaction_v1',
        signerPublicKey: recipient.keyPair.publicKey,
        recipientAddress: facade.network.publicKeyToAddress(sender.keyPair.publicKey) as Address,
        mosaics: [],
      });
    for (const type of ['aggregate_complete_transaction_v3', 'aggregate_bonded_transaction_v2']) {
      const { hash, fields } = signedAggregate(type, [qslTransfer(), acknowledgement()]);
      const result = verifyPendingQslCard({
        facade,
        aggregateTransactionHash: hash,
        cosignerPublicKey: recipient.keyPair.publicKey,
        fields,
      });
      expect(result).toMatchObject({ ok: false, reason: expect.stringContaining('not exactly a QSL card') as unknown });
    }
  });

  it('rejects a genuine card when the approver is not its recipient', () => {
    const { built, fields } = genuine();
    const someoneElse = accountFromPrivateKey(facade, '3'.repeat(64));
    const result = verifyPendingQslCard({
      facade,
      aggregateTransactionHash: built.hash,
      cosignerPublicKey: someoneElse.keyPair.publicKey,
      fields,
    });
    expect(result.ok).toBe(false);
  });

  it('rejects doctored fields (a different message shown than the one being approved)', () => {
    const { built, fields } = genuine();
    const doctored = Buffer.from(encodeQslMessage({ ...SAMPLE_QSL_DATA, band: '14MHz' })).toString('hex');
    for (const tampered of [
      { ...fields, message: doctored },
      { ...fields, maxFee: '1' },
    ]) {
      const result = verifyPendingQslCard({
        facade,
        aggregateTransactionHash: built.hash,
        cosignerPublicKey: recipient.keyPair.publicKey,
        fields: tampered,
      });
      expect(result.ok).toBe(false);
    }
  });

  it('rejects malformed fields without throwing', () => {
    const { built, fields } = genuine();
    for (const tampered of [
      { ...fields, signature: 'zz' },
      { ...fields, message: 'abc' },
      { ...fields, deadline: '-1' },
      { ...fields, signerPublicKey: '00' },
    ]) {
      const result = verifyPendingQslCard({
        facade,
        aggregateTransactionHash: built.hash,
        cosignerPublicKey: recipient.keyPair.publicKey,
        fields: tampered,
      });
      expect(result).toEqual({ ok: false, reason: 'the pending transaction fields are malformed' });
    }
  });
});

describe('approvalWindowHours (TODO-040)', () => {
  const network = { maxApprovalWindowHours: 47, blockGenerationTargetSeconds: 30 };

  it('gives the network maximum minus margin for the default 5760-block lock', () => {
    expect(approvalWindowHours(5760n, network)).toBe(47);
  });

  it('stays an hour inside a shorter hash lock', () => {
    expect(approvalWindowHours(1440n, network)).toBe(11); // 12h of lock
  });

  it('follows a smaller network-published maximum or faster block time', () => {
    expect(approvalWindowHours(5760n, { ...network, maxApprovalWindowHours: 23 })).toBe(23);
    expect(approvalWindowHours(5760n, { ...network, blockGenerationTargetSeconds: 15 })).toBe(23); // 24h of lock
  });

  it('never lets server-supplied values lengthen the window', () => {
    expect(approvalWindowHours(10_000n, { maxApprovalWindowHours: 1000, blockGenerationTargetSeconds: 300 })).toBe(47);
    expect(approvalWindowHours(1440n, { maxApprovalWindowHours: 1000, blockGenerationTargetSeconds: 300 })).toBe(11);
  });
});
