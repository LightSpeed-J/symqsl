import { Hash256, PrivateKey, PublicKey } from 'symbol-sdk';
import { SymbolFacade, calculateTransactionFee, models as sc } from 'symbol-sdk/symbol';
import type { Address, KeyPair } from 'symbol-sdk/symbol';
import { callsignClaimKey, encodeCallsignClaim, type DirectoryNetwork } from '../src/directory/callsign.js';
import { encodeQslMessage } from '../src/qsl/message.js';
import { QSL_REQUIRED_COSIGNATURES, type PendingQslCardView, type QslCardData } from '../src/qsl/types.js';

// The hash lock only has to confirm within the next block or so; the aggregate's deadline is what
// bounds how long the contacted station has to approve (see `approvalWindowHours`).
const HASH_LOCK_DEADLINE_HOURS = 2;
// An aggregate complete (a callsign claim) only has to confirm within the next block or so, and must
// stay within the network's `maxTransactionLifetime` (6h on the public testnet).
const CLAIM_DEADLINE_HOURS = 2;
// Symbol caps an aggregate bonded transaction's deadline at `maxBondedTransactionLifetime` (48h in
// the reference network config) from the network's current time. One hour of margin keeps a client
// whose clock runs somewhat fast from producing a deadline the node rejects — which, since that
// would happen only after the hash lock confirmed, would forfeit the bond.
export const MAX_APPROVAL_WINDOW_HOURS = 47;
// The network's target block time (`blockGenerationTargetTime`, 30s on Symbol), used to convert a
// hash lock duration in blocks into wall-clock time.
const TARGET_BLOCK_SECONDS = 30;

/**
 * How long the contacted station gets to approve: the aggregate's deadline, capped by the network
 * maximum and by the hash lock — once the lock expires the pending aggregate is dropped and the bond
 * forfeited, so a deadline past it would only promise time that doesn't exist. One hour is kept back
 * from the lock's nominal duration since real block times vary (TODO-040).
 *
 * `network` comes from the symqsl server's `GET /network/params`, which reads it from the node. It
 * is untrusted (R8), so it can only shorten the window: the cap never exceeds
 * {@link MAX_APPROVAL_WINDOW_HOURS} and the block time used never exceeds the 30s Symbol target.
 */
export function approvalWindowHours(
  hashLockDurationBlocks: bigint,
  network: { maxApprovalWindowHours: number; blockGenerationTargetSeconds: number },
): number {
  const capHours = Math.min(MAX_APPROVAL_WINDOW_HOURS, network.maxApprovalWindowHours);
  const blockSeconds = Math.min(TARGET_BLOCK_SECONDS, network.blockGenerationTargetSeconds);
  const lockHours = Math.floor((Number(hashLockDurationBlocks) * blockSeconds) / 3600);
  return Math.min(capHours, lockHours - 1);
}

/** Detached cosignature shape expected by symqsl's `POST /qsl/:hash/approve` and, in turn, by the
 * Symbol REST gateway's `/transactions/cosignature` endpoint. */
export interface CosignatureJson {
  version: string;
  signerPublicKey: string;
  signature: string;
  parentHash: string;
}

/**
 * Sets `transaction.fee` from its serialized size and the network's recommended fee multiplier,
 * reserving room for `cosignatureCount` cosignatures that will be attached later: the node judges an
 * aggregate's fee against its size *with* cosignatures, so leaving them out could make a fully
 * approved card unconfirmable and forfeit its bond (TODO-033, security-critic finding).
 */
export function applyFee(transaction: sc.Transaction, feeMultiplier: bigint, cosignatureCount = 0): void {
  transaction.fee = new sc.Amount(calculateTransactionFee(transaction, Number(feeMultiplier), cosignatureCount));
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
  /** The transaction's deadline, as a network timestamp (ms since the network's epoch). */
  deadline: bigint;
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
  /** How many hours the contacted station gets to approve (see {@link approvalWindowHours}). */
  approvalHours: number;
}): BuiltTransaction {
  const { facade, senderKeyPair, recipientPublicKeyHex, qslData, feeMultiplier, approvalHours } = params;
  // A card addressed to oneself confirms on the issuer's signature alone: it is never a two-party
  // card (GET /qsl/:hash answers 409) and the server refuses it, so refuse before anything is signed.
  if (recipientPublicKeyHex.toUpperCase() === senderKeyPair.publicKey.toString().toUpperCase()) {
    throw new Error("The recipient public key is the issuer's own; a QSL card needs the contacted station's key");
  }
  const aggregate = createQslAggregate({
    facade,
    senderPublicKey: senderKeyPair.publicKey,
    recipientPublicKey: new PublicKey(recipientPublicKeyHex),
    message: encodeQslMessage(qslData),
    deadline: facade.now().addHours(approvalHours).timestamp,
  });

  applyFee(aggregate, feeMultiplier, QSL_REQUIRED_COSIGNATURES);
  const signature = facade.signTransaction(senderKeyPair, aggregate);
  const payloadJson = facade.transactionFactory.static.attachSignature(aggregate, signature);

  return {
    payloadJson,
    hash: facade.hashTransaction(aggregate).toString(),
    fee: BigInt(aggregate.fee.value),
    deadline: BigInt(aggregate.deadline.value),
  };
}

/**
 * The one shape a symqsl QSL aggregate has (see {@link buildQslAggregateBonded}). Shared by the
 * builder and by {@link verifyPendingQslCard}, so "what the issuing station builds" and "what the
 * contacted station agrees to cosign" can never drift apart.
 */
function createQslAggregate(params: {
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
  if (!facade.verifyTransaction(aggregate, aggregate.signature)) {
    return { ok: false, reason: "the issuing station's signature does not verify" };
  }
  return { ok: true, message };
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

  const deadline = facade.now().addHours(HASH_LOCK_DEADLINE_HOURS).timestamp;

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

  return {
    payloadJson,
    hash: facade.hashTransaction(hashLock).toString(),
    fee: BigInt(hashLock.fee.value),
    deadline: BigInt(hashLock.deadline.value),
  };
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

/**
 * Builds and signs a callsign self-claim (TODO-049, design study §3.3): an aggregate complete,
 * signed by the station alone, whose single embedded `account_metadata_transaction_v1` writes the
 * canonical claim value under the callsign's key on the station's *own* account. Only new entries
 * are built (`valueSizeDelta` = value length); the node refuses one whose key already holds a value.
 * Needs no hash lock and no cosignature.
 */
export function buildCallsignClaimTransaction(params: {
  facade: SymbolFacade;
  keyPair: KeyPair;
  network: DirectoryNetwork;
  callsign: string;
  feeMultiplier: bigint;
}): BuiltTransaction {
  const { facade, keyPair, network, callsign, feeMultiplier } = params;
  const value = encodeCallsignClaim({ network, callsign });
  // See createQslAggregate for why the SDK's `any`-typed return is asserted.
  const ownAddress = facade.network.publicKeyToAddress(keyPair.publicKey) as Address;
  const metadata = facade.transactionFactory.createEmbedded({
    type: 'account_metadata_transaction_v1',
    signerPublicKey: keyPair.publicKey,
    targetAddress: ownAddress,
    scopedMetadataKey: callsignClaimKey(callsign),
    valueSizeDelta: value.length,
    value,
  });
  const embeddedTransactions = [metadata];
  const aggregate = facade.transactionFactory.create({
    type: 'aggregate_complete_transaction_v3',
    signerPublicKey: keyPair.publicKey,
    fee: 0n,
    deadline: facade.now().addHours(CLAIM_DEADLINE_HOURS).timestamp,
    transactionsHash: SymbolFacade.hashEmbeddedTransactions(embeddedTransactions),
    transactions: embeddedTransactions,
  });
  applyFee(aggregate, feeMultiplier);
  const signature = facade.signTransaction(keyPair, aggregate);
  return {
    payloadJson: facade.transactionFactory.static.attachSignature(aggregate, signature),
    hash: facade.hashTransaction(aggregate).toString(),
    fee: BigInt(aggregate.fee.value),
    deadline: BigInt(aggregate.deadline.value),
  };
}
