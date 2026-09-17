import { describe, expect, it } from 'vitest';
import { SymbolTransactionFactory, models as sc } from 'symbol-sdk/symbol';
import type { QslCardData } from '../src/qsl/types.js';
import { getFacade } from './facade.js';
import { accountFromPrivateKey, buildQslAggregateBonded } from './transactionBuilder.js';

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
