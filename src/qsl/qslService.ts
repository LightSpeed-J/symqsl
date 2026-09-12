import { config } from '../config.js';
import { getFacade } from '../symbol/facade.js';
import { getCurrencyMosaicId, getRecommendedFeeMultiplier } from '../symbol/networkInfo.js';
import {
  announceCosignature,
  announcePartialTransaction,
  announceTransaction,
  getConfirmedTransaction,
  getTransactionStatus,
} from '../symbol/restClient.js';
import {
  accountFromPrivateKey,
  buildHashLockTransaction,
  buildQslAggregateBonded,
  buildQslApprovalCosignature,
} from '../symbol/transactionBuilder.js';
import { decodeQslMessage } from './message.js';
import type { QslCardData, QslCardView } from './types.js';

const MICRO_XYM_PER_XYM = 1_000_000n;

export interface CreateQslCardInput {
  qslData: QslCardData;
  /** Private key (hex) of the issuing station. Signs both the hash lock and the QSL aggregate. */
  senderPrivateKey: string;
  /** Public key (hex) of the contacted station, who will need to approve (cosign) the card. */
  recipientPublicKey: string;
}

export interface CreateQslCardResult {
  aggregateTransactionHash: string;
  hashLockTransactionHash: string;
}

/**
 * Creates a QSL card on-chain: locks a bond (hash lock) and announces the QSL data as an
 * aggregate bonded transaction. The card is not yet permanent — it becomes so only once the
 * recipient approves it via {@link approveQslCard}.
 */
export async function createQslCard(input: CreateQslCardInput): Promise<CreateQslCardResult> {
  const facade = getFacade();
  const sender = accountFromPrivateKey(facade, input.senderPrivateKey);
  const [currencyMosaicId, feeMultiplier] = await Promise.all([
    getCurrencyMosaicId(),
    getRecommendedFeeMultiplier(),
  ]);

  const aggregate = buildQslAggregateBonded({
    facade,
    senderKeyPair: sender.keyPair,
    recipientPublicKeyHex: input.recipientPublicKey,
    qslData: input.qslData,
    feeMultiplier,
  });

  const hashLock = buildHashLockTransaction({
    facade,
    senderKeyPair: sender.keyPair,
    aggregateTransactionHash: aggregate.hash,
    currencyMosaicId,
    lockedAmountMicroXym: BigInt(config.hashLockAmountXym) * MICRO_XYM_PER_XYM,
    durationBlocks: config.hashLockDurationBlocks,
    feeMultiplier,
  });

  await announceTransaction(hashLock.payloadJson);
  await waitForConfirmation(hashLock.hash);
  await announcePartialTransaction(aggregate.payloadJson);

  return { aggregateTransactionHash: aggregate.hash, hashLockTransactionHash: hashLock.hash };
}

/** Approves a pending QSL card by cosigning its aggregate bonded transaction. */
export async function approveQslCard(aggregateTransactionHash: string, cosignerPrivateKey: string): Promise<void> {
  const facade = getFacade();
  const cosigner = accountFromPrivateKey(facade, cosignerPrivateKey);
  const cosignature = buildQslApprovalCosignature({
    cosignerKeyPair: cosigner.keyPair,
    aggregateTransactionHash,
  });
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

function extractQslData(confirmedTransactionJson: Record<string, unknown>): QslCardData {
  const transaction = confirmedTransactionJson.transaction as { transactions: Array<{ transaction: { message: string } }> };
  const [embedded] = transaction.transactions;
  if (!embedded) {
    throw new Error('QSL aggregate transaction has no embedded transfer');
  }
  return decodeQslMessage(embedded.transaction.message);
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
