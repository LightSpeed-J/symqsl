import { config } from '../config.js';
import { getCurrencyMosaicId, getGenerationHashSeed, getRecommendedFeeMultiplier } from '../symbol/networkInfo.js';
import {
  announceCosignature,
  announcePartialTransaction,
  announceTransaction,
  getConfirmedTransaction,
  getTransactionStatus,
  type CosignatureJson,
} from '../symbol/restClient.js';
import {
  MalformedPayloadError,
  TRANSACTION_TYPE,
  computeTransactionHash,
  hashLockLockedHash,
  parseTransactionPayload,
  verifyTransactionSignature,
  type ParsedTransactionPayload,
} from '../symbol/transactionPayload.js';
import { decodeQslMessage } from './message.js';
import type { QslCardData, QslCardView } from './types.js';

export interface CreateQslCardInput {
  /** Hash lock transaction, already built and signed client-side (`attachSignature` JSON). */
  signedHashLockPayload: string;
  /** QSL aggregate bonded transaction, already built and signed client-side. */
  signedAggregatePayload: string;
  /** Hash of the signed aggregate, computed client-side when it was built. */
  aggregateTransactionHash: string;
  /** Hash of the signed hash lock, computed client-side when it was built. */
  hashLockTransactionHash: string;
}

export interface CreateQslCardResult {
  aggregateTransactionHash: string;
  hashLockTransactionHash: string;
}

export interface NetworkParams {
  currencyMosaicId: string;
  feeMultiplier: string;
  hashLockAmountXym: number;
  hashLockDurationBlocks: string;
}

/**
 * Network/config parameters a client needs to build a hash lock + QSL aggregate transaction
 * locally that this server will accept: the currency mosaic id, the currently recommended fee
 * multiplier, and the hash lock bond amount/duration this server's `createQslCard` expects.
 */
export async function getNetworkParams(): Promise<NetworkParams> {
  const [currencyMosaicId, feeMultiplier] = await Promise.all([getCurrencyMosaicId(), getRecommendedFeeMultiplier()]);
  return {
    currencyMosaicId: currencyMosaicId.toString(),
    feeMultiplier: feeMultiplier.toString(),
    hashLockAmountXym: config.hashLockAmountXym,
    hashLockDurationBlocks: config.hashLockDurationBlocks.toString(),
  };
}

/**
 * Thrown when a `POST /qsl` submission's signed payloads are malformed or don't belong together;
 * the app error handler maps `status` straight to the HTTP response.
 */
export class InvalidQslSubmissionError extends Error {
  readonly status = 400;
  constructor(message: string) {
    super(message);
    this.name = 'InvalidQslSubmissionError';
  }
}

function parseSignedPayload(payloadJson: string, fieldName: string): ParsedTransactionPayload {
  try {
    return parseTransactionPayload((JSON.parse(payloadJson) as { payload: string }).payload);
  } catch (error) {
    if (error instanceof MalformedPayloadError) throw new InvalidQslSubmissionError(`${fieldName}: ${error.message}`);
    throw error;
  }
}

/**
 * Checks, before anything is relayed, that a `POST /qsl` submission is internally consistent: a
 * genuinely signed hash lock that locks funds against a genuinely signed aggregate bonded
 * transaction from the same signer, whose hashes are the ones the client claimed. This is what
 * stops the server from announcing arbitrary bytes to the shared node and then spending up to the
 * full confirmation-wait budget polling a hash that will never confirm (risk R7 / TODO-015). The
 * Symbol node re-validates everything anyway; this only has to reject what it would reject too.
 *
 * `expectedSignerPublicKey` (the HTTP-signature `keyid`, when the request was signature-verified)
 * additionally binds the payloads to the authenticated caller, so a caller's rate-limit budget is
 * spent only on transactions it actually signed.
 *
 * Returns the (uppercase hex) public key that signed both payloads, which the route uses as the
 * per-signer concurrency key.
 */
export function assertConsistentQslSubmission(
  input: CreateQslCardInput,
  generationHashSeed: Buffer,
  expectedSignerPublicKey?: string,
): string {
  const hashLock = parseSignedPayload(input.signedHashLockPayload, 'signedHashLockPayload');
  const aggregate = parseSignedPayload(input.signedAggregatePayload, 'signedAggregatePayload');

  if (hashLock.type !== TRANSACTION_TYPE.hashLock) {
    throw new InvalidQslSubmissionError('signedHashLockPayload is not a hash lock transaction');
  }
  if (aggregate.type !== TRANSACTION_TYPE.aggregateBonded) {
    throw new InvalidQslSubmissionError('signedAggregatePayload is not an aggregate bonded transaction');
  }
  if (computeTransactionHash(hashLock, generationHashSeed) !== input.hashLockTransactionHash.toUpperCase()) {
    throw new InvalidQslSubmissionError('hashLockTransactionHash does not match signedHashLockPayload');
  }
  if (computeTransactionHash(aggregate, generationHashSeed) !== input.aggregateTransactionHash.toUpperCase()) {
    throw new InvalidQslSubmissionError('aggregateTransactionHash does not match signedAggregatePayload');
  }
  if (!verifyTransactionSignature(hashLock, generationHashSeed)) {
    throw new InvalidQslSubmissionError('signedHashLockPayload has an invalid signature for this network');
  }
  if (!verifyTransactionSignature(aggregate, generationHashSeed)) {
    throw new InvalidQslSubmissionError('signedAggregatePayload has an invalid signature for this network');
  }
  let lockedHash: string;
  try {
    lockedHash = hashLockLockedHash(hashLock);
  } catch (error) {
    if (error instanceof MalformedPayloadError) {
      throw new InvalidQslSubmissionError(`signedHashLockPayload: ${error.message}`);
    }
    throw error;
  }
  if (lockedHash !== input.aggregateTransactionHash.toUpperCase()) {
    throw new InvalidQslSubmissionError('signedHashLockPayload does not lock aggregateTransactionHash');
  }
  if (hashLock.signerPublicKey !== aggregate.signerPublicKey) {
    throw new InvalidQslSubmissionError('signedHashLockPayload and signedAggregatePayload have different signers');
  }
  if (expectedSignerPublicKey !== undefined && aggregate.signerPublicKey !== expectedSignerPublicKey.toUpperCase()) {
    throw new InvalidQslSubmissionError('signed payloads were not signed by the authenticated request signer');
  }
  return aggregate.signerPublicKey;
}

/**
 * Step 1 of creating a QSL card: {@link assertConsistentQslSubmission} against the connected
 * network's generation hash seed. Nothing has been announced yet when this returns; the route runs
 * it before taking a concurrency slot, so a rejected submission never occupies one.
 */
export async function validateQslSubmission(
  input: CreateQslCardInput,
  {
    expectedSignerPublicKey,
    generationHashSeedProvider = getGenerationHashSeed,
  }: { expectedSignerPublicKey?: string; generationHashSeedProvider?: () => Promise<Buffer> } = {},
): Promise<{ signerPublicKey: string }> {
  return {
    signerPublicKey: assertConsistentQslSubmission(input, await generationHashSeedProvider(), expectedSignerPublicKey),
  };
}

/**
 * Step 2 of creating a QSL card, only after {@link validateQslSubmission} passed: announces the
 * hash lock (bond) first, then — once it's confirmed — the aggregate bonded transaction carrying the
 * QSL data. The card is not yet permanent — it becomes so only once the recipient approves it via
 * {@link approveQslCard}.
 */
export async function relayQslCard(input: CreateQslCardInput): Promise<CreateQslCardResult> {
  await announceTransaction(input.signedHashLockPayload);
  await waitForConfirmation(input.hashLockTransactionHash);
  await announcePartialTransaction(input.signedAggregatePayload);

  return {
    aggregateTransactionHash: input.aggregateTransactionHash,
    hashLockTransactionHash: input.hashLockTransactionHash,
  };
}

/** Approves a pending QSL card by announcing a cosignature that was already built client-side. */
export async function approveQslCard(cosignature: CosignatureJson): Promise<void> {
  await announceCosignature(cosignature);
}

/** Looks up a QSL card by its aggregate transaction hash, decoding the card data once confirmed. */
export async function getQslCard(aggregateTransactionHash: string): Promise<QslCardView> {
  const status = await getTransactionStatus(aggregateTransactionHash);

  if (status.group === 'confirmed') {
    const confirmed = await getConfirmedTransaction(aggregateTransactionHash);
    return {
      aggregateTransactionHash,
      state: 'approved',
      confirmedAtHeight: status.height,
      data: extractQslData(confirmed),
    };
  }

  if (status.group === 'failed') {
    return { aggregateTransactionHash, state: 'rejected_or_expired' };
  }

  return { aggregateTransactionHash, state: 'awaiting_approval' };
}

/**
 * The confirmed aggregate carries two embedded transfers (see `client/transactionBuilder.ts`'s
 * `buildQslAggregateBonded` doc comment for why): the QSL data transfer, which has a message, and
 * the recipient's zero-value acknowledgement transfer, which doesn't. Find the one with a message
 * rather than assuming a fixed position, so this doesn't silently break if that order ever changes.
 */
export function extractQslData(confirmedTransactionJson: Record<string, unknown>): QslCardData {
  const transaction = confirmedTransactionJson.transaction as { transactions: { transaction: { message?: string } }[] };
  const withMessage = transaction.transactions.filter((embedded) => embedded.transaction.message);
  if (withMessage.length !== 1) {
    throw new Error(
      `QSL aggregate transaction has ${withMessage.length} embedded transfers with a message (expected exactly 1)`,
    );
  }
  return decodeQslMessage(withMessage[0].transaction.message!);
}

async function waitForConfirmation(
  hash: string,
  { timeoutMs = 60_000, intervalMs = 4_000 }: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const status = await getTransactionStatus(hash);
    if (status.group === 'confirmed') return;
    if (status.group === 'failed') {
      throw new Error(`Transaction ${hash} failed: ${status.code ?? 'unknown error'}`);
    }
    await sleep(intervalMs);
  }
  throw new Error(`Transaction ${hash} did not confirm within ${timeoutMs}ms`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
