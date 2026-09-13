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

export function accountFromPrivateKey(facade: SymbolFacade, privateKeyHex: string) {
  return facade.createAccount(new PrivateKey(privateKeyHex));
}

export interface BuiltTransaction {
  payloadJson: string;
  hash: string;
}

/**
 * Builds and signs the aggregate bonded transaction that *is* the QSL card: a transfer from the
 * issuing station to the contacted station whose message carries the QSL data as JSON. Because
 * it's bonded (not complete), it only becomes permanent once the recipient cosigns it — that
 * cosignature is the "approval" step in create -> approve -> store -> reference.
 */
export function buildQslAggregateBonded(params: {
  facade: SymbolFacade;
  senderKeyPair: KeyPair;
  recipientPublicKeyHex: string;
  qslData: QslCardData;
  feeMultiplier: bigint;
}): BuiltTransaction {
  const { facade, senderKeyPair, recipientPublicKeyHex, qslData, feeMultiplier } = params;
  // `Network.publicKeyToAddress`'s declared return type is an unconstrained generic that resolves
  // to `any` for the base `Network` type `facade.network` carries — assert the type explicitly
  // since we know from the SDK's docs that a Symbol facade's network always produces a Symbol
  // `Address` (a plain type annotation on `recipientAddress` wouldn't suppress the `any` leak,
  // since the assignment is unsafe at the expression itself, not just the variable's declared type).
  const recipientAddress = facade.network.publicKeyToAddress(new PublicKey(recipientPublicKeyHex)) as Address;

  const embeddedTransfer = facade.transactionFactory.createEmbedded({
    type: 'transfer_transaction_v1',
    signerPublicKey: senderKeyPair.publicKey,
    recipientAddress,
    message: encodeQslMessage(qslData),
  });

  const transactionsHash = SymbolFacade.hashEmbeddedTransactions([embeddedTransfer]);
  const deadline = facade.now().addHours(DEADLINE_HOURS).timestamp;

  const aggregate = facade.transactionFactory.create({
    type: 'aggregate_bonded_transaction_v3',
    signerPublicKey: senderKeyPair.publicKey,
    fee: 0n,
    deadline,
    transactionsHash,
    transactions: [embeddedTransfer],
  });

  applyFee(aggregate, feeMultiplier);
  const signature = facade.signTransaction(senderKeyPair, aggregate);
  const payloadJson = facade.transactionFactory.static.attachSignature(aggregate, signature);

  return { payloadJson, hash: facade.hashTransaction(aggregate).toString() };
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

  return { payloadJson, hash: facade.hashTransaction(hashLock).toString() };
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
