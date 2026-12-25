import { PublicKey, Signature, type Hash256 } from 'symbol-sdk';
import { SymbolFacade, models as sc } from 'symbol-sdk/symbol';
import type { Address } from 'symbol-sdk/symbol';
import type { PendingQslCardView, QslCardView } from '../src/qsl/types.js';
import { verifySignature, verifyTransactionSignature } from './signatureCheck.js';

// The QSL card's one aggregate shape and the checks of a card against it: the approver's of a
// pending card (risk R9 / TODO-032) and a reader's of a confirmed one (TODO-072). Nothing here signs
// or reads a key: it is shared by the signing builder (transactionBuilder.ts) and by read-only
// commands that only verify (TODO-066, design study §5.1).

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

type SignedCardFields = Pick<PendingQslCardView, 'signerPublicKey' | 'signature' | 'maxFee' | 'deadline' | 'message'>;

/**
 * Rebuilds a card from reported (untrusted) fields in the one allowed shape, with
 * `recipientPublicKey` as the contacted station, and checks that it hashes to
 * `aggregateTransactionHash` and that the issuer's signature verifies. The generation hash seed and
 * network come from `facade` only, never from a report.
 */
function rebuildSignedCard(params: {
  facade: SymbolFacade;
  aggregateTransactionHash: string;
  recipientPublicKey: PublicKey;
  fields: SignedCardFields;
}): { message: Uint8Array; hash: Hash256 } | { failed: 'malformed' | 'hash' | 'signature' } {
  const { facade, aggregateTransactionHash, recipientPublicKey, fields } = params;
  // Strict formats first: Buffer.from(hex) would silently drop invalid characters rather than throw.
  const formats: [string, RegExp][] = [
    [fields.signerPublicKey, /^[0-9a-fA-F]{64}$/],
    [fields.signature, /^[0-9a-fA-F]{128}$/],
    [fields.message, /^(?:[0-9a-fA-F]{2})+$/],
    [fields.maxFee, /^\d+$/],
    [fields.deadline, /^\d+$/],
  ];
  if (!formats.every(([value, pattern]) => typeof value === 'string' && pattern.test(value))) {
    return { failed: 'malformed' };
  }
  let aggregate: sc.Transaction;
  let message: Uint8Array;
  try {
    message = Uint8Array.from(Buffer.from(fields.message, 'hex'));
    aggregate = createQslAggregate({
      facade,
      senderPublicKey: new PublicKey(fields.signerPublicKey),
      recipientPublicKey,
      message,
      deadline: BigInt(fields.deadline),
    });
    aggregate.fee = new sc.Amount(BigInt(fields.maxFee));
    aggregate.signature = new sc.Signature(Uint8Array.from(Buffer.from(fields.signature, 'hex')));
  } catch {
    return { failed: 'malformed' };
  }
  const hash = facade.hashTransaction(aggregate);
  if (hash.toString() !== aggregateTransactionHash.toUpperCase()) return { failed: 'hash' };
  if (!verifyTransactionSignature(facade, aggregate)) return { failed: 'signature' };
  return { message, hash };
}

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
  const rebuilt = rebuildSignedCard({
    facade,
    aggregateTransactionHash,
    recipientPublicKey: cosignerPublicKey,
    fields,
  });
  if (!('failed' in rebuilt)) return { ok: true, message: rebuilt.message };
  switch (rebuilt.failed) {
    case 'malformed':
      return { ok: false, reason: 'the pending transaction fields are malformed' };
    case 'hash':
      return {
        ok: false,
        reason:
          'it is not exactly a QSL card from the stated issuing station to your account (it may contain other ' +
          'transactions, e.g. ones moving your funds, or be addressed to someone else)',
      };
    case 'signature':
      return { ok: false, reason: "the issuing station's signature does not verify" };
  }
}

/**
 * Checks a card the server reports as approved without trusting that report (TODO-072): rebuilt in
 * the one allowed shape from the reported fields, it must hash to `cardId` (what the user asked
 * for), and the issuer's signature and the approver's cosignature must both verify. What stays the
 * server's word is that the card was confirmed, and when. Returns why it fails, or undefined.
 */
export function confirmedCardProblem(facade: SymbolFacade, cardId: string, card: QslCardView): string | undefined {
  const { issuerPublicKey, approverPublicKey, issuerSignature, approverSignature, maxFee, deadline, messageHex } = card;
  if (issuerSignature === undefined || maxFee === undefined || deadline === undefined) {
    return "the server did not return what is needed to check the card's signatures (a symqsl server before 0.2.0 does not)";
  }
  if (approverSignature === undefined) {
    // A multisig approver has none of its own; symqsl's approve never makes such a card.
    return "the server did not return the approving account's signature (a multisig account has none this command can check)";
  }
  const malformed = 'the server returned malformed card fields';
  if (
    typeof issuerPublicKey !== 'string' ||
    typeof messageHex !== 'string' ||
    typeof approverPublicKey !== 'string' ||
    !/^[0-9a-fA-F]{64}$/.test(approverPublicKey) ||
    typeof approverSignature !== 'string' ||
    !/^[0-9a-fA-F]{128}$/.test(approverSignature)
  ) {
    return malformed;
  }
  // The output shows the server's own ID field: it must be the card that was asked for.
  // Hex first: toUpperCase alone would take a look-alike (the ligature U+FB00 becomes "FF").
  const hash = /^[0-9a-fA-F]{64}$/;
  if (typeof card.aggregateTransactionHash !== 'string' || !hash.test(card.aggregateTransactionHash)) return malformed;
  if (!hash.test(cardId)) return 'the card ID is not 64 hex digits';
  if (card.aggregateTransactionHash.toUpperCase() !== cardId.toUpperCase()) {
    return 'the server returned a card with another ID';
  }
  // One account signing both sides is no approval by a second party.
  if (approverPublicKey.toUpperCase() === issuerPublicKey.toUpperCase()) {
    return 'the issuing and the approving account are the same';
  }
  const approver = new PublicKey(approverPublicKey);
  const rebuilt = rebuildSignedCard({
    facade,
    aggregateTransactionHash: cardId,
    recipientPublicKey: approver,
    fields: { signerPublicKey: issuerPublicKey, signature: issuerSignature, maxFee, deadline, message: messageHex },
  });
  if ('failed' in rebuilt) {
    switch (rebuilt.failed) {
      case 'malformed':
        return malformed;
      case 'hash':
        return (
          'what the server returned is not the content of the card with this ID, or the card is not in the exact ' +
          'form symqsl makes'
        );
      case 'signature':
        return "the issuing account's signature does not verify";
    }
  }
  if (!verifySignature(approver, rebuilt.hash.bytes, new Signature(approverSignature))) {
    return "the approving account's signature does not verify";
  }
  return undefined;
}
