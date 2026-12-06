import { PublicKey } from 'symbol-sdk';
import { SymbolFacade, models as sc } from 'symbol-sdk/symbol';
import type { Address } from 'symbol-sdk/symbol';
import type { PendingQslCardView } from '../src/qsl/types.js';
import { verifyTransactionSignature } from './signatureCheck.js';

// The QSL card's one aggregate shape and the approver's check of a pending card against it
// (risk R9 / TODO-032). Nothing here signs or reads a key: it is shared by the signing builder
// (transactionBuilder.ts) and by read-only commands that only verify (TODO-066, design study §5.1).

/**
 * The one shape a symqsl QSL aggregate has (see transactionBuilder.ts's `buildQslAggregateBonded`). Shared by the
 * builder and by {@link verifyPendingQslCard}, so "what the issuing station builds" and "what the
 * contacted station agrees to cosign" can never drift apart.
 */
export function createQslAggregate(params: {
  facade: SymbolFacade;
  senderPublicKey: PublicKey;
  recipientPublicKey: PublicKey;
  message: Uint8Array;
  deadline: bigint;
}): sc.Transaction {
  const { facade, senderPublicKey, recipientPublicKey, message, deadline } = params;
  // `Network.publicKeyToAddress`'s declared return type is an unconstrained generic that resolves
  // to `any` for the base `Network` type `facade.network` carries — assert the type explicitly
  // since we know from the SDK's docs that a Symbol facade's network always produces a Symbol
  // `Address` (a plain type annotation on the variable wouldn't suppress the `any` leak, since the
  // assignment is unsafe at the expression itself, not just the variable's declared type).
  const recipientAddress = facade.network.publicKeyToAddress(recipientPublicKey) as Address;
  const senderAddress = facade.network.publicKeyToAddress(senderPublicKey) as Address;

  const qslDataTransfer = facade.transactionFactory.createEmbedded({
    type: 'transfer_transaction_v1',
    signerPublicKey: senderPublicKey,
    recipientAddress,
    message,
  });

  const acknowledgementTransfer = facade.transactionFactory.createEmbedded({
    type: 'transfer_transaction_v1',
    signerPublicKey: recipientPublicKey,
    recipientAddress: senderAddress,
    mosaics: [],
  });

  const embeddedTransactions = [qslDataTransfer, acknowledgementTransfer];
  return facade.transactionFactory.create({
    type: 'aggregate_bonded_transaction_v3',
    signerPublicKey: senderPublicKey,
    fee: 0n,
    deadline,
    transactionsHash: SymbolFacade.hashEmbeddedTransactions(embeddedTransactions),
    transactions: embeddedTransactions,
  });
}

/** What a pending QSL aggregate looks like as `GET /qsl/:hash/pending` reports it. */
export type PendingQslCardFields = PendingQslCardView;

/**
 * Checks, before the contacted station cosigns, that the pending aggregate behind
 * `aggregateTransactionHash` is exactly a QSL card from `fields.signerPublicKey` to
 * `cosignerPublicKey` carrying `fields.message` — nothing more (risk R9 / TODO-032). Cosigning an
 * aggregate approves *every* transaction embedded in it, so a malicious issuing station could
 * otherwise hide, say, a transfer out of the approver's account next to the QSL data.
 *
 * The check doesn't trust `fields` (they come from the symqsl server, relayed from a node): it
 * rebuilds the aggregate in the only allowed shape, with the approver's *own* public key as the
 * recipient, and accepts only if that rebuild hashes to the hash being approved. Any other embedded
 * transaction, a different recipient, or doctored fields all change the hash.
 */
export function verifyPendingQslCard(params: {
  facade: SymbolFacade;
  aggregateTransactionHash: string;
  cosignerPublicKey: PublicKey;
  fields: PendingQslCardFields;
}): { ok: true; message: Uint8Array } | { ok: false; reason: string } {
  const { facade, aggregateTransactionHash, cosignerPublicKey, fields } = params;
  // Strict formats first: Buffer.from(hex) would silently drop invalid characters rather than throw.
  const formats: [string, RegExp][] = [
    [fields.signerPublicKey, /^[0-9a-fA-F]{64}$/],
    [fields.signature, /^[0-9a-fA-F]{128}$/],
    [fields.message, /^(?:[0-9a-fA-F]{2})+$/],
    [fields.maxFee, /^\d+$/],
    [fields.deadline, /^\d+$/],
  ];
  if (!formats.every(([value, pattern]) => typeof value === 'string' && pattern.test(value))) {
    return { ok: false, reason: 'the pending transaction fields are malformed' };
  }
  let aggregate: sc.Transaction;
  let message: Uint8Array;
  try {
    message = Uint8Array.from(Buffer.from(fields.message, 'hex'));
    aggregate = createQslAggregate({
      facade,
      senderPublicKey: new PublicKey(fields.signerPublicKey),
      recipientPublicKey: cosignerPublicKey,
      message,
      deadline: BigInt(fields.deadline),
    });
    aggregate.fee = new sc.Amount(BigInt(fields.maxFee));
    aggregate.signature = new sc.Signature(Uint8Array.from(Buffer.from(fields.signature, 'hex')));
  } catch {
    return { ok: false, reason: 'the pending transaction fields are malformed' };
  }
  const rebuiltHash = facade.hashTransaction(aggregate).toString();
  if (rebuiltHash !== aggregateTransactionHash.toUpperCase()) {
    return {
      ok: false,
      reason:
        'it is not exactly a QSL card from the stated issuing station to your account (it may contain other ' +
        'transactions, e.g. ones moving your funds, or be addressed to someone else)',
    };
  }
  if (!verifyTransactionSignature(facade, aggregate)) {
    return { ok: false, reason: "the issuing station's signature does not verify" };
  }
  return { ok: true, message };
}
