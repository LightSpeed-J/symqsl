import { config } from '../config.js';
import { getCurrencyMosaicId, getRecommendedFeeMultiplier } from '../symbol/networkInfo.js';
import {
  announceCosignature,
  announcePartialTransaction,
  announceTransaction,
  getConfirmedTransaction,
  getTransactionStatus,
  type CosignatureJson,
} from '../symbol/restClient.js';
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
 * Announces a QSL card that was already built and signed client-side: the hash lock (bond) first,
 * then — once it's confirmed — the aggregate bonded transaction carrying the QSL data. The card is
 * not yet permanent — it becomes so only once the recipient approves it via {@link approveQslCard}.
 */
export async function createQslCard(input: CreateQslCardInput): Promise<CreateQslCardResult> {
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
