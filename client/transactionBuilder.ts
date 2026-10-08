import { Hash256, PrivateKey, PublicKey } from 'symbol-sdk';
import { SymbolFacade, calculateTransactionFee, models as sc } from 'symbol-sdk/symbol';
import type { Address, KeyPair } from 'symbol-sdk/symbol';
import { encodeQslMessage } from '../src/qsl/message.js';
import type { QslCardData } from '../src/qsl/types.js';

const DEADLINE_HOURS = 2;

/** Detached cosignature shape expected by symqsl's `POST /qsl/:hash/approve` and, in turn, by the
 * Symbol REST gateway's `/transactions/cosignature` endpoint. */
export interface CosignatureJson {
  version: string;
  signerPublicKey: string;
  signature: string;
  parentHash: string;
}

/** Sets `transaction.fee` from its serialized size and the network's recommended fee multiplier. */
function applyFee(transaction: sc.Transaction, feeMultiplier: bigint): void {
  transaction.fee = new sc.Amount(calculateTransactionFee(transaction, Number(feeMultiplier)));
}

/**
 * Wraps `PrivateKey` construction so a malformed hex string never reaches the caller as-is:
 * symbol-sdk's own exception for an invalid private key includes a short fragment of the offending
 * input in its message, which would otherwise leak into terminal output via `cli.ts`'s top-level
 * `main().catch`.
 */
export function accountFromPrivateKey(facade: SymbolFacade, privateKeyHex: string) {
  let privateKey: PrivateKey;
  try {
    privateKey = new PrivateKey(privateKeyHex);
  } catch {
    throw new Error('Invalid private key format');
  }
  return facade.createAccount(privateKey);
}

export interface BuiltTransaction {
  payloadJson: string;
  hash: string;
  /** The fee set on the transaction, in micro-XYM (see `client/spendingLimits.ts`). */
  fee: bigint;
}

/**
 * Builds and signs the aggregate bonded transaction that *is* the QSL card. It embeds two transfer
 * transactions:
 *
 * 1. The QSL data transfer, signed by the issuing station, carrying the QSL data as JSON in its
 *    message (sender -> recipient).
 * 2. A zero-value "acknowledgement" transfer, signed by the *contacted* station, carrying no
 *    mosaics and no message (recipient -> sender).
 *
 * Symbol determines an aggregate's required cosigners from the *signers* of its embedded
 * transactions — a plain transfer's recipient is never a required signer of anything, only its
 * sender is (see https://docs.symbol.dev/concepts/aggregate-transaction.html). A single
 * sender-signed transfer would therefore have no required cosigner beyond the sender, who already
 * signs the aggregate itself — meaning the "approval" step would be purely cosmetic and the
 * aggregate could confirm the moment the hash lock clears, with the named contact never having
 * consented. Embedding transaction 2, whose only job is to force the recipient to be a required
 * cosigner, is what makes the recipient's cosignature (the "approval" step in
 * create -> approve -> store -> reference) actually load-bearing on-chain rather than cosmetic.
 */
export function buildQslAggregateBonded(params: {
  facade: SymbolFacade;
  senderKeyPair: KeyPair;
  recipientPublicKeyHex: string;
  qslData: QslCardData;
  feeMultiplier: bigint;
}): BuiltTransaction {
  const { facade, senderKeyPair, recipientPublicKeyHex, qslData, feeMultiplier } = params;
  const recipientPublicKey = new PublicKey(recipientPublicKeyHex);
  // `Network.publicKeyToAddress`'s declared return type is an unconstrained generic that resolves
  // to `any` for the base `Network` type `facade.network` carries — assert the type explicitly
  // since we know from the SDK's docs that a Symbol facade's network always produces a Symbol
  // `Address` (a plain type annotation on the variable wouldn't suppress the `any` leak, since the
  // assignment is unsafe at the expression itself, not just the variable's declared type).
  const recipientAddress = facade.network.publicKeyToAddress(recipientPublicKey) as Address;
  const senderAddress = facade.network.publicKeyToAddress(senderKeyPair.publicKey) as Address;

  const qslDataTransfer = facade.transactionFactory.createEmbedded({
    type: 'transfer_transaction_v1',
    signerPublicKey: senderKeyPair.publicKey,
    recipientAddress,
    message: encodeQslMessage(qslData),
  });

  const acknowledgementTransfer = facade.transactionFactory.createEmbedded({
    type: 'transfer_transaction_v1',
    signerPublicKey: recipientPublicKey,
    recipientAddress: senderAddress,
    mosaics: [],
  });

  const embeddedTransactions = [qslDataTransfer, acknowledgementTransfer];
  const transactionsHash = SymbolFacade.hashEmbeddedTransactions(embeddedTransactions);
  const deadline = facade.now().addHours(DEADLINE_HOURS).timestamp;

  const aggregate = facade.transactionFactory.create({
    type: 'aggregate_bonded_transaction_v3',
    signerPublicKey: senderKeyPair.publicKey,
    fee: 0n,
    deadline,
    transactionsHash,
    transactions: embeddedTransactions,
  });

  applyFee(aggregate, feeMultiplier);
  const signature = facade.signTransaction(senderKeyPair, aggregate);
  const payloadJson = facade.transactionFactory.static.attachSignature(aggregate, signature);

  return { payloadJson, hash: facade.hashTransaction(aggregate).toString(), fee: BigInt(aggregate.fee.value) };
}

/**
 * Builds and signs the hash lock (bond) transaction that must be announced and confirmed before
 * the network will accept the corresponding aggregate bonded transaction.
 */
export function buildHashLockTransaction(params: {
  facade: SymbolFacade;
  senderKeyPair: KeyPair;
  aggregateTransactionHash: string;
  currencyMosaicId: bigint;
  lockedAmountMicroXym: bigint;
  durationBlocks: bigint;
  feeMultiplier: bigint;
}): BuiltTransaction {
  const {
    facade,
    senderKeyPair,
    aggregateTransactionHash,
    currencyMosaicId,
    lockedAmountMicroXym,
    durationBlocks,
    feeMultiplier,
  } = params;

  const deadline = facade.now().addHours(DEADLINE_HOURS).timestamp;

  const hashLock = facade.transactionFactory.create({
    type: 'hash_lock_transaction_v1',
    signerPublicKey: senderKeyPair.publicKey,
    fee: 0n,
    deadline,
    mosaic: { mosaicId: currencyMosaicId, amount: lockedAmountMicroXym },
    duration: durationBlocks,
    hash: new Hash256(aggregateTransactionHash),
  });

  applyFee(hashLock, feeMultiplier);
  const signature = facade.signTransaction(senderKeyPair, hashLock);
  const payloadJson = facade.transactionFactory.static.attachSignature(hashLock, signature);

  return { payloadJson, hash: facade.hashTransaction(hashLock).toString(), fee: BigInt(hashLock.fee.value) };
}

/** Builds the recipient's approval: a detached cosignature over the QSL aggregate's hash. */
export function buildQslApprovalCosignature(params: {
  cosignerKeyPair: KeyPair;
  aggregateTransactionHash: string;
}): CosignatureJson {
  const { cosignerKeyPair, aggregateTransactionHash } = params;
  const cosignature = SymbolFacade.cosignTransactionHash(cosignerKeyPair, new Hash256(aggregateTransactionHash), true);
  return cosignature.toJson() as CosignatureJson;
}
