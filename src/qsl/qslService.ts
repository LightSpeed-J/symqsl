import { config } from '../config.js';
import { normalizeAddressHex, publicKeyToAddressHex } from '../symbol/address.js';
import {
  getCurrencyMosaicId,
  getDeadlineLimits,
  getGenerationHashSeed,
  getMinFeeMultiplier,
  getNetworkTimeMs,
  getMaxMessageSize,
  getNetworkIdentifier,
  getRecommendedFeeMultiplier,
  NETWORK_BYTES,
  type DeadlineLimits,
  type SymbolNetwork,
} from '../symbol/networkInfo.js';
import {
  announceCosignature,
  announcePartialTransaction,
  announceTransaction,
  getConfirmedTransaction,
  getPartialTransaction,
  listPartialTransactions,
  getTransactionStatus,
  NODE_STATUS_CODE_PATTERN,
  SymbolRestError,
  type CosignatureJson,
} from '../symbol/restClient.js';
import {
  MalformedPayloadError,
  TRANSACTION_TYPE,
  COSIGNATURE_SIZE,
  computeTransactionHash,
  embeddedTransactions,
  type EmbeddedTransactionSummary,
  hashLockDetails,
  isEmbeddedTransfer,
  transactionNetwork,
  type HashLockDetails,
  parseTransactionPayload,
  verifyTransactionSignature,
  type ParsedTransactionPayload,
} from '../symbol/transactionPayload.js';
import { decodeQslMessage, isQslCardData } from './message.js';
import { QSL_REQUIRED_COSIGNATURES, type PendingQslCardView, type QslCardData, type QslCardView } from './types.js';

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
  /** Longest approval window a client should give (the network's bonded-aggregate lifetime minus 1h), in hours. */
  maxApprovalWindowHours: number;
  /** The network's target block time, in seconds, for converting the hash lock duration to time. */
  blockGenerationTargetSeconds: number;
  /** Largest transfer message (bytes) the network accepts; a bigger QSL message would forfeit the bond (TODO-037). */
  maxMessageSize: number;
  /** Which Symbol network the server's node belongs to; the CLI refuses to build for any other. */
  network: SymbolNetwork;
}

/**
 * Network/config parameters a client needs to build a hash lock + QSL aggregate transaction
 * locally that this server will accept: the currency mosaic id, the currently recommended fee
 * multiplier, and the hash lock bond amount/duration this server's `POST /qsl` validation (`validateQslSubmission`) expects.
 */
export async function getNetworkParams(): Promise<NetworkParams> {
  const [currencyMosaicId, feeMultiplier, limits, maxMessageSize, network] = await Promise.all([
    getCurrencyMosaicId(),
    getRecommendedFeeMultiplier(),
    getDeadlineLimits(),
    getMaxMessageSize(),
    getNetworkIdentifier(),
  ]);
  return {
    currencyMosaicId: currencyMosaicId.toString(),
    feeMultiplier: feeMultiplier.toString(),
    hashLockAmountXym: config.hashLockAmountXym,
    hashLockDurationBlocks: config.hashLockDurationBlocks.toString(),
    // One hour of clock-skew margin under the network maximum, as the client also assumes.
    maxApprovalWindowHours: Number((limits.maxBondedTransactionLifetimeMs - HOUR_MS) / HOUR_MS),
    blockGenerationTargetSeconds: Number(limits.blockGenerationTargetMs / 1000n),
    maxMessageSize,
    network,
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
 * What a `POST /qsl` submission is checked against: the connected network's generation hash seed
 * and current minimum fee multiplier, and the hash lock parameters this server advertises via
 * `GET /network/params`.
 */
export interface SubmissionContext {
  generationHashSeed: Buffer;
  minFeeMultiplier: bigint;
  currencyMosaicId: bigint;
  hashLockAmountMicroXym: bigint;
  hashLockDurationBlocks: bigint;
  /** The node's current network time (ms since the network's epoch), which deadlines are measured against. */
  networkTimeMs: bigint;
  /** The network's deadline-related settings, from the node's `/network/properties`. */
  limits: DeadlineLimits;
  /** Largest transfer message (bytes) the network accepts. */
  maxMessageSize: number;
  /** The node's network, which every embedded header and address must belong to. */
  network: SymbolNetwork;
  /**
   * Whether this submission's hash lock is already confirmed — i.e. this is a resubmission after
   * the aggregate's relay failed (TODO-036). The lock's own deadline no longer matters then.
   */
  hashLockConfirmed: boolean;
}

/** The part of {@link SubmissionContext} that is cached for the process lifetime (no node request per call). */
export type QslNetworkContext = Pick<
  SubmissionContext,
  'generationHashSeed' | 'currencyMosaicId' | 'maxMessageSize' | 'network'
>;

export async function currentQslNetworkContext(): Promise<QslNetworkContext> {
  const [generationHashSeed, currencyMosaicId, maxMessageSize, network] = await Promise.all([
    getGenerationHashSeed(),
    getCurrencyMosaicId(),
    getMaxMessageSize(),
    getNetworkIdentifier(),
  ]);
  return { generationHashSeed, currencyMosaicId, maxMessageSize, network };
}

export async function currentSubmissionContext(input: CreateQslCardInput): Promise<SubmissionContext> {
  const [
    generationHashSeed,
    minFeeMultiplier,
    currencyMosaicId,
    networkTimeMs,
    limits,
    maxMessageSize,
    network,
    lockStatus,
  ] = await Promise.all([
    getGenerationHashSeed(),
    getMinFeeMultiplier(),
    getCurrencyMosaicId(),
    getNetworkTimeMs(),
    getDeadlineLimits(),
    getMaxMessageSize(),
    getNetworkIdentifier(),
    getTransactionStatus(input.hashLockTransactionHash).catch((error: unknown) => {
      // Unknown to the node: a first submission, not a resubmission.
      if (error instanceof SymbolRestError && error.status === 404) return undefined;
      throw error;
    }),
  ]);
  return {
    generationHashSeed,
    minFeeMultiplier,
    currencyMosaicId,
    networkTimeMs,
    limits,
    maxMessageSize,
    network,
    hashLockConfirmed: lockStatus?.group === 'confirmed',
    hashLockAmountMicroXym: config.hashLockAmountMicroXym,
    hashLockDurationBlocks: config.hashLockDurationBlocks,
  };
}

const HOUR_MS = 3_600_000n;
// The shortest approval window worth locking a bond for.
const MIN_APPROVAL_WINDOW_MS = HOUR_MS;
// Margin the server requires between the aggregate's deadline and the hash lock's nominal expiry.
// Deliberately much smaller than the client's own 1h (client/transactionBuilder.ts
// `approvalWindowHours`): if both sides took off the same hour, a client clock even a second fast
// would fail this check on every create (qa-critic finding, TODO-040 round 2, High). The client's
// larger margin is what absorbs block-time variance; this only rejects deadlines with none at all.
const LOCK_EXPIRY_MARGIN_MS = 600_000n;

/**
 * A deadline the node would reject — or that leaves no realistic time to approve — must be caught
 * here, before the hash lock is announced: the node only judges the aggregate after the lock has
 * confirmed, so a bad aggregate deadline would otherwise forfeit the bond (TODO-040). The aggregate
 * must also expire before the hash lock does (the lock's duration in blocks, at the target block
 * time), since an aggregate left pending past its lock is dropped anyway.
 */
function assertDeadlinesWorkable(
  hashLock: ParsedTransactionPayload,
  aggregate: ParsedTransactionPayload,
  lockDurationBlocks: bigint,
  context: SubmissionContext,
): void {
  const now = context.networkTimeMs;
  const { maxTransactionLifetimeMs, maxBondedTransactionLifetimeMs, blockGenerationTargetMs } = context.limits;
  // A resubmission's lock is already on-chain, so its (2h) deadline may well have passed (TODO-036).
  if (!context.hashLockConfirmed && (hashLock.deadline <= now || hashLock.deadline > now + maxTransactionLifetimeMs)) {
    throw new InvalidQslSubmissionError(
      'signedHashLockPayload deadline is in the past or beyond the network maximum ahead of network time (check the client clock)',
    );
  }
  if (aggregate.deadline < now + MIN_APPROVAL_WINDOW_MS || aggregate.deadline > now + maxBondedTransactionLifetimeMs) {
    throw new InvalidQslSubmissionError(
      'signedAggregatePayload deadline must be between 1h and the network maximum ahead of network time (check the client clock)',
    );
  }
  // For a resubmission this bound only loosens as time passes; the aggregate was checked against the
  // lock's lifetime when it was first submitted.
  if (aggregate.deadline > now + lockDurationBlocks * blockGenerationTargetMs - LOCK_EXPIRY_MARGIN_MS) {
    throw new InvalidQslSubmissionError(
      'signedAggregatePayload deadline is not at least 10 minutes before the hash lock nominally expires',
    );
  }
}

/**
 * Checks that the aggregate is shaped like a symqsl QSL card (`client/transactionBuilder.ts`'s
 * `createQslAggregate`): exactly two mosaic-free transfers, the QSL data from the aggregate's
 * signer S to the address of the other transfer's signer R, and R's message-less acknowledgement
 * back to S, with R != S. A card addressed to oneself would confirm on S's signature alone and
 * never be a two-party card (it reads as 409 from `GET /qsl/:hash`), and a message over the
 * network limit is rejected by the node only after the lock confirmed — both would waste the bond.
 */
function assertQslAggregateShape(
  aggregate: ParsedTransactionPayload,
  maxMessageSize: number,
  network: SymbolNetwork,
): void {
  const networkByte = NETWORK_BYTES[network];
  const notAQslCard = (reason: string) =>
    new InvalidQslSubmissionError(`signedAggregatePayload is not a QSL card (${reason})`);
  let embedded: EmbeddedTransactionSummary[];
  try {
    embedded = embeddedTransactions(aggregate);
  } catch (error) {
    if (error instanceof MalformedPayloadError)
      throw new InvalidQslSubmissionError(`signedAggregatePayload: ${error.message}`);
    throw error;
  }
  if (transactionNetwork(aggregate) !== networkByte) {
    throw new InvalidQslSubmissionError(`signedAggregatePayload is not for this server's network (${network})`);
  }
  const transfers = embedded.filter(isEmbeddedTransfer);
  if (embedded.length !== 2 || transfers.length !== 2 || transfers.some((entry) => entry.mosaicCount !== 0)) {
    throw notAQslCard('expected two mosaic-free transfers');
  }
  if (transfers.some((entry) => entry.version !== 1 || entry.network !== networkByte)) {
    throw notAQslCard(`embedded transfers must be version 1 on this server's network (${network})`);
  }
  const [data, acknowledgement] = transfers;
  if (data.signerPublicKey !== aggregate.signerPublicKey || acknowledgement.message.length !== 0) {
    throw notAQslCard('unexpected transfer roles');
  }
  if (acknowledgement.signerPublicKey === aggregate.signerPublicKey) {
    throw new InvalidQslSubmissionError(
      'signedAggregatePayload is addressed to its own issuer; a QSL card needs two stations',
    );
  }
  if (
    data.recipientAddress !== publicKeyToAddressHex(acknowledgement.signerPublicKey, networkByte) ||
    acknowledgement.recipientAddress !== publicKeyToAddressHex(aggregate.signerPublicKey, networkByte)
  ) {
    throw notAQslCard('transfer recipients do not match');
  }
  if (data.message.length === 0 || data.message.length > maxMessageSize) {
    throw new InvalidQslSubmissionError(
      `signedAggregatePayload QSL message is ${data.message.length} bytes; the network accepts 1 to ${maxMessageSize}`,
    );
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
 * The hash lock must also be one that can actually confirm and that matches what this server
 * advertises: the currency mosaic, the advertised amount and duration, and a max fee covering its
 * size at the network's current minimum fee multiplier. Otherwise a lock that sits unconfirmed
 * (e.g. under-fee) would hold a concurrency slot for the whole wait at no cost to the submitter
 * (security-critic finding, TODO-015 round 2, Medium).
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
  context: SubmissionContext,
  expectedSignerPublicKey?: string,
): string {
  return assertFreshSubmissionChecks(assertQslSubmissionShape(input, context, expectedSignerPublicKey), context);
}

/** The rest of {@link assertConsistentQslSubmission}: what needs the fresh node values. Returns the signer. */
function assertFreshSubmissionChecks(
  { hashLock, aggregate, lock }: ReturnType<typeof assertQslSubmissionShape>,
  context: SubmissionContext,
): string {
  // A lock already on-chain (a resubmission, possibly via another server) can no longer change, and
  // its fee no longer matters: refusing it over this server's config or today's minimum fee would
  // only block recovery of the bond (security-critic finding, round 3).
  if (
    !context.hashLockConfirmed &&
    (lock.amount !== context.hashLockAmountMicroXym || lock.durationBlocks !== context.hashLockDurationBlocks)
  ) {
    throw new InvalidQslSubmissionError(
      'signedHashLockPayload amount/duration do not match the hash lock parameters from GET /network/params',
    );
  }
  if (!context.hashLockConfirmed && hashLock.fee < BigInt(hashLock.bytes.length) * context.minFeeMultiplier) {
    throw new InvalidQslSubmissionError('signedHashLockPayload fee is below the network minimum for its size');
  }
  // Everything the node would only judge after the lock confirmed — and so forfeit the bond over —
  // must be caught here (TODO-037).
  // The node judges the aggregate's fee by its size including the approver's cosignature, which is
  // only attached later (TODO-033, security-critic finding).
  const sizeWithCosignature = BigInt(aggregate.bytes.length + COSIGNATURE_SIZE * QSL_REQUIRED_COSIGNATURES);
  if (aggregate.fee < sizeWithCosignature * context.minFeeMultiplier) {
    throw new InvalidQslSubmissionError(
      "signedAggregatePayload fee is below the network minimum for its size including the approver's cosignature",
    );
  }
  assertDeadlinesWorkable(hashLock, aggregate, lock.durationBlocks, context);
  return aggregate.signerPublicKey;
}

/**
 * The part of {@link assertConsistentQslSubmission} that needs only cached network values: hashes,
 * signatures, the lock's binding and mosaic, the card's shape and the signers. Run before any
 * per-request node query and before the process-wide budget is spent, so a malformed or foreign
 * submission costs neither (security-critic, G6 review 2026-11-15, High; TODO-035 (1)/(8)).
 */
export function assertQslSubmissionShape(
  input: CreateQslCardInput,
  context: QslNetworkContext,
  expectedSignerPublicKey?: string,
): { hashLock: ParsedTransactionPayload; aggregate: ParsedTransactionPayload; lock: HashLockDetails } {
  const { generationHashSeed } = context;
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
  let lock: HashLockDetails;
  try {
    lock = hashLockDetails(hashLock);
  } catch (error) {
    if (error instanceof MalformedPayloadError) {
      throw new InvalidQslSubmissionError(`signedHashLockPayload: ${error.message}`);
    }
    throw error;
  }
  if (lock.lockedHash !== input.aggregateTransactionHash.toUpperCase()) {
    throw new InvalidQslSubmissionError('signedHashLockPayload does not lock aggregateTransactionHash');
  }
  if (lock.mosaicId !== context.currencyMosaicId) {
    throw new InvalidQslSubmissionError('signedHashLockPayload does not lock the network currency mosaic');
  }
  assertQslAggregateShape(aggregate, context.maxMessageSize, context.network);
  if (hashLock.signerPublicKey !== aggregate.signerPublicKey) {
    throw new InvalidQslSubmissionError('signedHashLockPayload and signedAggregatePayload have different signers');
  }
  if (expectedSignerPublicKey !== undefined && aggregate.signerPublicKey !== expectedSignerPublicKey.toUpperCase()) {
    throw new InvalidQslSubmissionError('signed payloads were not signed by the authenticated request signer');
  }
  return { hashLock, aggregate, lock };
}

/**
 * Step 1 of creating a QSL card: {@link assertConsistentQslSubmission} against the current
 * {@link SubmissionContext}. Nothing has been announced yet when this returns; the route runs
 * it before taking a concurrency slot, so a rejected submission never occupies one.
 */
export async function validateQslSubmission(
  input: CreateQslCardInput,
  {
    expectedSignerPublicKey,
    submissionContextProvider,
    beforeNodeQueries,
  }: {
    expectedSignerPublicKey?: string;
    /** Tests: supplies the whole context (both the cached and the fresh part). */
    submissionContextProvider?: (input: CreateQslCardInput) => Promise<SubmissionContext>;
    /** Runs after the cached-value checks passed and before the fresh node queries (spends a budget; may throw). */
    beforeNodeQueries?: () => void;
  } = {},
): Promise<{ signerPublicKey: string; hashLockConfirmed: boolean }> {
  const shape = assertQslSubmissionShape(
    input,
    submissionContextProvider ? await submissionContextProvider(input) : await currentQslNetworkContext(),
    expectedSignerPublicKey,
  );
  beforeNodeQueries?.();
  const context = await (submissionContextProvider ?? currentSubmissionContext)(input);
  // The shape was checked against the cached values, which the fresh context repeats unchanged.
  return {
    signerPublicKey: assertFreshSubmissionChecks(shape, context),
    hashLockConfirmed: context.hashLockConfirmed,
  };
}

/**
 * Step 2 of creating a QSL card, only after {@link validateQslSubmission} passed: announces the
 * hash lock (bond) first, then — once it's confirmed — the aggregate bonded transaction carrying the
 * QSL data. The card is not yet permanent — it becomes so only once the recipient approves it via
 * {@link approveQslCard}.
 */
export async function relayQslCard(
  input: CreateQslCardInput,
  {
    retryDelayMs = AGGREGATE_ANNOUNCE_RETRY_MS,
    hashLockConfirmed = false,
  }: {
    retryDelayMs?: number;
    /**
     * From {@link validateQslSubmission}: the lock is already on-chain (a resubmission, TODO-036).
     * Then it is neither re-announced nor waited for — re-announcing an expired lock could make the
     * node record a `failed` status for a hash that in fact confirmed (security-critic finding).
     */
    hashLockConfirmed?: boolean;
  } = {},
): Promise<CreateQslCardResult> {
  if (!hashLockConfirmed) await announceAndConfirmHashLock(input);
  await announceAggregate(input, retryDelayMs);
  return {
    aggregateTransactionHash: input.aggregateTransactionHash,
    hashLockTransactionHash: input.hashLockTransactionHash,
  };
}

async function announceAndConfirmHashLock(input: CreateQslCardInput): Promise<void> {
  try {
    await announceTransaction(input.signedHashLockPayload);
  } catch (error) {
    // A timed-out announce, or a 5xx / dropped connection from a proxy in front of the node, may
    // still have reached the node; polling decides (and fails at the deadline if it really didn't
    // arrive), rather than reporting failure for an accepted lock (TODO-038).
    if (!isTransientNodeError(error)) throw error;
  }
  // From here the lock may be on its way to confirming, so every failure becomes a 502 relay error:
  // never a 4xx the client could mistake for "nothing was announced" (security-critic finding).
  try {
    await waitForConfirmation(input.hashLockTransactionHash);
  } catch (error) {
    // A `failed` status can also be recorded for a lock that confirmed in the meantime, e.g. when
    // another server re-announced it just as it confirmed; the confirmed record decides (security-critic, round 3).
    if (error instanceof TransactionFailedError && (await isConfirmed(input.hashLockTransactionHash))) return;
    if (error instanceof TransactionFailedError) {
      // On a first submission a failed lock never locked anything; the caller still keeps its file,
      // since only the chain can say for certain.
      throw new AggregateRelayError(
        `The node reports the hash lock failed (${error.code}); if it never confirmed, nothing was locked`,
        error,
      );
    }
    throw new AggregateRelayError(
      `The hash lock was announced but not seen to confirm; once it confirms, ${RESUBMIT_ADVICE}`,
      error,
    );
  }
}

/**
 * The bond is committed: a lost aggregate announce forfeits it, so transient failures are retried,
 * and a final failure tells the client it can resubmit the same payloads (TODO-036).
 */
async function announceAggregate(input: CreateQslCardInput, retryDelayMs: number): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await announcePartialTransaction(input.signedAggregatePayload);
      break;
    } catch (error) {
      if (!isTransientNodeError(error)) {
        throw new AggregateRelayError(
          `The hash lock confirmed, but aggregate ${input.aggregateTransactionHash} was refused (by the node or a proxy in front of it); ` +
            'resubmitting through this server is unlikely to help, but another server may succeed',
          error,
        );
      }
      if (attempt >= AGGREGATE_ANNOUNCE_ATTEMPTS) {
        throw new AggregateRelayError(
          `The hash lock confirmed, but announcing aggregate ${input.aggregateTransactionHash} failed; ${RESUBMIT_ADVICE}`,
          error,
        );
      }
      await sleep(retryDelayMs);
    }
  }
}

const AGGREGATE_ANNOUNCE_ATTEMPTS = 3;
const AGGREGATE_ANNOUNCE_RETRY_MS = 2_000;

async function isConfirmed(hash: string): Promise<boolean> {
  try {
    return (await getTransactionStatus(hash)).group === 'confirmed';
  } catch {
    return false;
  }
}

const RESUBMIT_ADVICE =
  'resubmit the same signed payloads (CLI: resubmit) to complete the card without a new bond, until 1h before the approval deadline';

/**
 * Anything that goes wrong in the relay after the hash lock was announced. Always 502, so the client
 * keeps its saved submission; the message says whether resubmitting it can help (TODO-036).
 */
export class AggregateRelayError extends Error {
  readonly status = 502;
  constructor(message: string, cause: unknown) {
    super(message, { cause });
    this.name = 'AggregateRelayError';
  }
}

/** A transaction the node reports in the `failed` group. */
export class TransactionFailedError extends Error {
  constructor(
    readonly hash: string,
    readonly code: string,
  ) {
    super(`Transaction ${hash} failed: ${code}`);
    this.name = 'TransactionFailedError';
  }
}

/** Approves a pending QSL card by announcing a cosignature that was already built client-side. */
export async function approveQslCard(cosignature: CosignatureJson): Promise<void> {
  await announceCosignature(cosignature);
}

/**
 * Looks up a QSL card by its aggregate transaction hash, decoding the card data once confirmed. A
 * confirmed aggregate is reported as `approved` only if it has exactly the shape a symqsl card has
 * (see {@link extractConfirmedQslCard}); anything else throws {@link NotAQslCardError} (HTTP 409).
 */
export async function getQslCard(aggregateTransactionHash: string): Promise<QslCardView> {
  const status = await getTransactionStatus(aggregateTransactionHash);

  if (status.group === 'confirmed') {
    const [confirmed, network] = await Promise.all([
      getConfirmedTransaction(aggregateTransactionHash),
      getNetworkIdentifier(),
    ]);
    // The confirming block's network timestamp, for judging callsign attestations at that moment
    // (TODO-023); left out unless it is a plain decimal.
    const timestamp = (confirmed.meta as { timestamp?: unknown } | undefined)?.timestamp;
    return {
      aggregateTransactionHash,
      state: 'approved',
      confirmedAtHeight: status.height,
      ...(typeof timestamp === 'string' && /^\d{1,20}$/.test(timestamp) ? { confirmedAtTimestamp: timestamp } : {}),
      ...extractConfirmedQslCard(confirmed, network, aggregateTransactionHash),
    };
  }

  if (status.group === 'failed') {
    return { aggregateTransactionHash, state: 'rejected_or_expired' };
  }

  return { aggregateTransactionHash, state: 'awaiting_approval' };
}

/** Thrown when a pending aggregate exists but is not shaped like a QSL card; maps to HTTP 409. */
export class NotAQslCardError extends Error {
  readonly status = 409;
  constructor(message: string) {
    super(message);
    this.name = 'NotAQslCardError';
  }
}

const HEX_FIELD_PATTERN = /^(?:[0-9a-fA-F]{2})+$/;
const DECIMAL_FIELD_PATTERN = /^\d+$/;

/**
 * Looks up a QSL card still waiting for the contacted station's approval and returns what that
 * station's CLI needs to verify it before cosigning (see {@link PendingQslCardView}). The server
 * does only a coarse shape check (exactly one message-bearing embedded transfer); the binding check
 * is the CLI's local rebuild-and-hash, which doesn't trust this server or the node.
 */
export async function getPendingQslCard(aggregateTransactionHash: string): Promise<PendingQslCardView> {
  const partial = await getPartialTransaction(aggregateTransactionHash);
  const transaction = partial.transaction as
    | {
        signerPublicKey?: unknown;
        signature?: unknown;
        maxFee?: unknown;
        deadline?: unknown;
        transactions?: { transaction?: { message?: unknown } }[];
      }
    | undefined;
  const embedded = Array.isArray(transaction?.transactions) ? transaction.transactions : [];
  const messages = embedded
    .map((entry) => entry.transaction?.message)
    .filter((message) => message !== undefined && message !== ''); // like extractConfirmedQslCard: the acknowledgement has none
  if (embedded.length !== 2 || messages.length !== 1) {
    throw new NotAQslCardError(
      `Pending transaction ${aggregateTransactionHash} is not a symqsl QSL card (${embedded.length} embedded transactions, ${messages.length} with a message)`,
    );
  }
  const fields = {
    signerPublicKey: transaction?.signerPublicKey,
    signature: transaction?.signature,
    maxFee: transaction?.maxFee,
    deadline: transaction?.deadline,
    message: messages[0],
  };
  for (const [name, value] of Object.entries(fields)) {
    const pattern = name === 'maxFee' || name === 'deadline' ? DECIMAL_FIELD_PATTERN : HEX_FIELD_PATTERN;
    if (typeof value !== 'string' || !pattern.test(value)) {
      throw new Error(`Symbol node returned a pending transaction with a malformed ${name}`);
    }
  }
  const strings = fields as Record<keyof typeof fields, string>;
  return {
    aggregateTransactionHash: aggregateTransactionHash.toUpperCase(),
    signerPublicKey: strings.signerPublicKey.toUpperCase(),
    signature: strings.signature.toUpperCase(),
    maxFee: strings.maxFee,
    deadline: strings.deadline,
    message: strings.message.toUpperCase(),
  };
}

// One node page per lookup, up to this many pages per `GET /qsl/pending`: bounds the per-call cost
// (at most PAGES list requests + PAGES x PAGE_SIZE card fetches) while letting a station with many
// cards of its own outstanding still see the ones awaiting it.
export const PENDING_PAGE_SIZE = 20;
export const PENDING_MAX_PAGES = 3;
const PENDING_FETCH_PARALLELISM = 5;
const HASH_PATTERN = /^[0-9a-fA-F]{64}$/;

export interface PendingQslCardList {
  cards: PendingQslCardView[];
  /** `true` when more pending transactions may exist beyond what was examined. */
  truncated: boolean;
}

/**
 * Lists QSL cards waiting for approval that involve `address` — what lets a contacted station find
 * cards addressed to it without being handed each hash out of band (TODO-040). Each entry is the
 * same reshaped view as {@link getPendingQslCard}; anything not shaped like a QSL card, gone from the
 * pool, or failing to fetch is skipped rather than failing the whole list. Best-effort by design:
 * the node's `address` filter also matches cards the address *issued* and anything a third party
 * addresses to it, so at most {@link PENDING_MAX_PAGES} pages are examined and `truncated` says when
 * more may exist. As with the single-card endpoint, the approver trusts none of it: the CLI verifies
 * every entry by rebuild-and-hash before showing it as approvable.
 */
export async function listPendingQslCards(address: string): Promise<PendingQslCardList> {
  // A Set: entries can shift between pages while they are fetched one after another.
  const hashSet = new Set<string>();
  let truncated = false;
  for (let pageNumber = 1; pageNumber <= PENDING_MAX_PAGES; pageNumber++) {
    const page = await listPartialTransactions(address, PENDING_PAGE_SIZE, pageNumber);
    // Sliced so the fan-out stays bounded even if the node ignores `pageSize`.
    const entries = (Array.isArray(page.data) ? page.data : []).slice(0, PENDING_PAGE_SIZE);
    for (const entry of entries) {
      const hash = entry.meta?.hash;
      if (typeof hash === 'string' && HASH_PATTERN.test(hash)) hashSet.add(hash.toUpperCase());
    }
    if (entries.length < PENDING_PAGE_SIZE) break;
    if (pageNumber === PENDING_MAX_PAGES) truncated = true;
  }
  const hashes = [...hashSet];
  const cards: PendingQslCardView[] = [];
  // A few at a time rather than all at once, to keep bursts against the shared node small.
  for (let start = 0; start < hashes.length; start += PENDING_FETCH_PARALLELISM) {
    const batch = hashes.slice(start, start + PENDING_FETCH_PARALLELISM);
    const results = await Promise.allSettled(batch.map((hash) => getPendingQslCard(hash)));
    for (const result of results) {
      if (result.status === 'fulfilled') {
        cards.push(result.value);
      } else if (!isExpectedPendingSkip(result.reason)) {
        // A card that failed to load (timeout, 5xx...) may be one awaiting this address, so the
        // list can no longer claim to be complete (security-critic finding, TODO-040 round 2).
        truncated = true;
      }
    }
  }
  return { cards, truncated };
}

/** Not a QSL card, or gone from the pool between listing and fetching: nothing was missed. */
function isExpectedPendingSkip(error: unknown): boolean {
  return error instanceof NotAQslCardError || (error instanceof SymbolRestError && error.status === 404);
}

const PUBLIC_KEY_PATTERN = /^[0-9a-fA-F]{64}$/;

interface ConfirmedEmbeddedTransfer {
  type?: unknown;
  network?: unknown;
  signerPublicKey?: unknown;
  recipientAddress?: unknown;
  message?: unknown;
  mosaics?: unknown;
}

/**
 * Checks that a confirmed transaction (the REST gateway's `/transactions/confirmed/:hash` JSON) has
 * exactly the shape `client/transactionBuilder.ts`'s `createQslAggregate` builds, and returns the
 * card data with the two accounts involved. Without this, any single account could confirm an
 * aggregate (bonded or complete) carrying one QSL-shaped transfer and have it reported as
 * `approved` (security-critic finding, TODO-031). Required:
 *
 * - an aggregate *bonded* transaction with exactly two embedded transfers and no mosaics;
 * - the QSL data transfer (the one with a message) signed by the aggregate's signer S and sent to
 *   the address of the other transfer's signer R;
 * - the acknowledgement transfer (no message) signed by R, R != S, and sent to S's address.
 *
 * R being an embedded signer of a *confirmed* aggregate already proves R cosigned it (consensus
 * rejects an aggregate missing a required cosignature), so the cosignature list isn't re-checked.
 * The two transfers are told apart by role, not position. The aggregate, both transfers and both
 * addresses must be on the server's node's `network` (TODO-064 (6)): the view then names it, so a
 * reader can compare it with the network they accept. The card data is decoded leniently
 * ({@link decodeQslMessage}, so not held to the approval-time rules) but must still have the
 * {@link isQslCardData} shape; the raw message is returned too (`messageHex`), so a verifier can
 * apply the strict rules itself (TODO-064 (1)).
 */
export function extractConfirmedQslCard(
  confirmedTransactionJson: Record<string, unknown>,
  network: SymbolNetwork,
  aggregateTransactionHash = 'the transaction',
): {
  network: SymbolNetwork;
  data: QslCardData;
  messageHex: string;
  issuerPublicKey: string;
  approverPublicKey: string;
} & Pick<QslCardView, 'issuerSignature' | 'approverSignature' | 'maxFee' | 'deadline'> {
  const notAQslCard = (reason: string) =>
    new NotAQslCardError(`Confirmed transaction ${aggregateTransactionHash} is not a symqsl QSL card (${reason})`);
  const transaction = confirmedTransactionJson.transaction as
    | {
        type?: unknown;
        network?: unknown;
        signerPublicKey?: unknown;
        signature?: unknown;
        maxFee?: unknown;
        deadline?: unknown;
        cosignatures?: unknown;
        transactions?: { transaction?: ConfirmedEmbeddedTransfer }[];
      }
    | undefined;
  if (transaction?.type !== TRANSACTION_TYPE.aggregateBonded) throw notAQslCard('not an aggregate bonded transaction');
  const networkByte = NETWORK_BYTES[network];
  if (transaction.network !== networkByte) throw notAQslCard(`not a ${network} transaction`);
  const issuer = transaction.signerPublicKey;
  if (typeof issuer !== 'string' || !PUBLIC_KEY_PATTERN.test(issuer)) throw notAQslCard('malformed signer');
  const embedded = (Array.isArray(transaction.transactions) ? transaction.transactions : []).map(
    (entry) => entry.transaction ?? {},
  );
  if (embedded.length !== 2) throw notAQslCard(`${embedded.length} embedded transactions`);
  const withMessage = embedded.filter((entry) => typeof entry.message === 'string' && entry.message !== '');
  if (withMessage.length !== 1) throw notAQslCard(`${withMessage.length} embedded transfers with a message`);
  const dataTransfer = withMessage[0];
  const acknowledgement = embedded.find((entry) => entry !== dataTransfer)!;
  for (const entry of embedded) {
    if (entry.type !== TRANSACTION_TYPE.transfer) throw notAQslCard('an embedded transaction is not a transfer');
    if (entry.network !== networkByte) throw notAQslCard(`an embedded transfer is not a ${network} transaction`);
    if (entry.mosaics !== undefined && !(Array.isArray(entry.mosaics) && entry.mosaics.length === 0)) {
      throw notAQslCard('an embedded transfer moves mosaics');
    }
  }
  if (acknowledgement.message !== undefined && acknowledgement.message !== '') {
    throw notAQslCard('the acknowledgement transfer has a message');
  }
  const approver = acknowledgement.signerPublicKey;
  if (
    typeof dataTransfer.signerPublicKey !== 'string' ||
    dataTransfer.signerPublicKey.toUpperCase() !== issuer.toUpperCase()
  ) {
    throw notAQslCard('the QSL data transfer is not signed by the issuer');
  }
  if (
    typeof approver !== 'string' ||
    !PUBLIC_KEY_PATTERN.test(approver) ||
    approver.toUpperCase() === issuer.toUpperCase()
  ) {
    throw notAQslCard('the acknowledgement transfer is not signed by a second account');
  }
  const dataRecipient = normalizeAddressHex(dataTransfer.recipientAddress);
  const acknowledgementRecipient = normalizeAddressHex(acknowledgement.recipientAddress);
  if (dataRecipient === undefined || acknowledgementRecipient === undefined)
    throw notAQslCard('malformed recipient address');
  if (dataRecipient !== publicKeyToAddressHex(approver, networkByte)) {
    throw notAQslCard('the QSL data transfer is not addressed to the approving account');
  }
  if (acknowledgementRecipient !== publicKeyToAddressHex(issuer, networkByte)) {
    throw notAQslCard('the acknowledgement transfer is not addressed to the issuer');
  }
  // Buffer's hex decoding stops silently at the first bad digit: never pass such bytes on as the card's.
  if (!HEX_FIELD_PATTERN.test(dataTransfer.message as string)) throw notAQslCard('the message is not hex');
  let data: unknown;
  try {
    data = decodeQslMessage(dataTransfer.message as string);
  } catch {
    data = undefined;
  }
  // Two-party but not QSL data at all (bad JSON, not an object, non-string fields): still not a
  // symqsl card, so 409 rather than a 502 or an "approved" card whose `data` breaks its type.
  if (!isQslCardData(data)) throw notAQslCard('the message is not QSL card data');
  return {
    network,
    data,
    messageHex: (dataTransfer.message as string).toUpperCase(),
    issuerPublicKey: issuer.toUpperCase(),
    approverPublicKey: approver.toUpperCase(),
    ...signedFields(transaction, approver),
  };
}

const SIGNATURE_PATTERN = /^[0-9a-fA-F]{128}$/;
const UINT64_PATTERN = /^\d{1,20}$/;

/**
 * The parts of a confirmed card a reader needs to check its signatures (TODO-072). A malformed or
 * missing one is left out rather than failing the lookup: the reader then cannot verify the card and
 * says so. The approver's cosignature can be missing for real: a multisig account's cosigners sign
 * in its place (symqsl's own `approve` never makes such a card).
 */
function signedFields(
  transaction: { signature?: unknown; maxFee?: unknown; deadline?: unknown; cosignatures?: unknown },
  approver: string,
): Pick<QslCardView, 'issuerSignature' | 'approverSignature' | 'maxFee' | 'deadline'> {
  const { signature, maxFee, deadline } = transaction;
  const cosignatures = (Array.isArray(transaction.cosignatures) ? transaction.cosignatures : []) as ({
    signerPublicKey?: unknown;
    signature?: unknown;
  } | null)[];
  const approval = cosignatures.find(
    (entry) =>
      typeof entry?.signerPublicKey === 'string' && entry.signerPublicKey.toUpperCase() === approver.toUpperCase(),
  )?.signature;
  return {
    ...(typeof signature === 'string' && SIGNATURE_PATTERN.test(signature)
      ? { issuerSignature: signature.toUpperCase() }
      : {}),
    ...(typeof approval === 'string' && SIGNATURE_PATTERN.test(approval)
      ? { approverSignature: approval.toUpperCase() }
      : {}),
    ...(typeof maxFee === 'string' && UINT64_PATTERN.test(maxFee) ? { maxFee } : {}),
    ...(typeof deadline === 'string' && UINT64_PATTERN.test(deadline) ? { deadline } : {}),
  };
}

export async function waitForConfirmation(
  hash: string,
  { timeoutMs = 60_000, intervalMs = 4_000 }: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<void> {
  // Monotonic: a wall clock stepped forward would end the wait early and fail a relay whose lock
  // may still confirm; one stepped back would stretch it.
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    let status;
    try {
      status = await getTransactionStatus(hash);
    } catch (error) {
      // Right after the announce the node may not know the hash yet (404), a single poll may time
      // out under load, or a proxy may answer 5xx / drop the connection. Giving up here would strand
      // an already-announced hash lock whose bond is then forfeited, so all of these just mean "not
      // confirmed yet" until the deadline (TODO-034, TODO-038). Other 4xx still abort at once.
      if (!isTransientStatusError(error)) throw error;
      await sleep(intervalMs);
      continue;
    }
    if (status.group === 'confirmed') return;
    if (status.group === 'failed') {
      // The code ends up in the client's error message and the log: only the node's code form, never
      // arbitrary node text (TODO-090).
      const code =
        status.code !== undefined && NODE_STATUS_CODE_PATTERN.test(status.code) ? status.code : 'unknown error';
      throw new TransactionFailedError(hash, code);
    }
    await sleep(intervalMs);
  }
  throw new Error(`Transaction ${hash} did not confirm within ${timeoutMs}ms`);
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
}

/** A timeout, a 429 or 5xx (typically from a proxy or throttling in front of the node) or a dropped connection. */
function isTransientNodeError(error: unknown): boolean {
  return (
    isTimeoutError(error) ||
    // Classified by what the node (or its proxy) answered: a 401/407 we pass on as 502 is a refusal.
    (error instanceof SymbolRestError &&
      ((error.nodeStatus ?? error.status) === 429 || (error.nodeStatus ?? error.status) >= 500)) ||
    // undici's fetch rejects with `TypeError: fetch failed` on connection-level failures.
    (error instanceof TypeError && error.message === 'fetch failed')
  );
}

function isTransientStatusError(error: unknown): boolean {
  return (error instanceof SymbolRestError && error.status === 404) || isTransientNodeError(error);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
