import { addressHexToBase32, normalizeAddressHex, publicKeyToAddressHex } from '../symbol/address.js';
import {
  getDeadlineLimits,
  getGenerationHashSeed,
  getMinFeeMultiplier,
  getNetworkIdentifier,
  getNetworkTimeMs,
  NETWORK_BYTES,
  type SymbolNetwork,
} from '../symbol/networkInfo.js';
import {
  announceTransaction,
  getAccountInfo,
  listAccountMetadata,
  SymbolRestError,
  type MetadataEntryJson,
} from '../symbol/restClient.js';
import {
  computeTransactionHash,
  embeddedTransactions,
  MalformedPayloadError,
  parseTransactionPayload,
  TRANSACTION_TYPE,
  transactionNetwork,
  verifyTransactionSignature,
  type ParsedTransactionPayload,
} from '../symbol/transactionPayload.js';
import { callsignClaimKey, canonicalCallsign, decodeCallsignClaimStrict, metadataKeyHex } from './callsign.js';

// The server side of the callsign -> public key directory's first stage (TODO-049, design study
// docs/architecture/design-study-log-matching-and-directory.md §3.3/§3.6): relaying a station's
// self-claim and listing the self-claims for a callsign. Self-claims are unverified by definition —
// anyone can claim any callsign — so nothing here makes a mapping trustworthy; the CLI shows them as
// unverified and needs the user's explicit consent to use one. Third-party attestations (§3.4/§3.5)
// are a later stage.

/** Thrown when a submitted claim is malformed or not exactly a self-claim; maps to HTTP 400. */
export class InvalidCallsignClaimError extends Error {
  readonly status = 400;
  constructor(message: string) {
    super(message);
    this.name = 'InvalidCallsignClaimError';
  }
}

/**
 * The network values a claim's shape is checked against. Both are cached for the process lifetime
 * (`networkInfo.ts`), so checking a submission against them costs no node request.
 */
export interface ClaimNetworkContext {
  generationHashSeed: Buffer;
  network: SymbolNetwork;
}

/** The values a claim's fee and deadline are checked against; the first two are fetched fresh. */
export interface ClaimTimingContext {
  minFeeMultiplier: bigint;
  networkTimeMs: bigint;
  maxTransactionLifetimeMs: bigint;
}

/** Everything a claim submission is checked against (injectable in tests, like `SubmissionContext`). */
export type ClaimSubmissionContext = ClaimNetworkContext & ClaimTimingContext;

export async function currentClaimNetworkContext(): Promise<ClaimNetworkContext> {
  const [generationHashSeed, network] = await Promise.all([getGenerationHashSeed(), getNetworkIdentifier()]);
  return { generationHashSeed, network };
}

export async function currentClaimTimingContext(): Promise<ClaimTimingContext> {
  const [minFeeMultiplier, networkTimeMs, limits] = await Promise.all([
    getMinFeeMultiplier(),
    getNetworkTimeMs(),
    getDeadlineLimits(),
  ]);
  return { minFeeMultiplier, networkTimeMs, maxTransactionLifetimeMs: limits.maxTransactionLifetimeMs };
}

export interface ValidatedCallsignClaim {
  transactionHash: string;
  signerPublicKey: string;
  callsign: string;
}

/** A claim whose shape has been checked, with what {@link assertClaimFeeAndDeadline} still needs. */
export interface ShapeCheckedCallsignClaim {
  claim: ValidatedCallsignClaim;
  fee: bigint;
  size: number;
  deadline: bigint;
}

function parseClaimPayload(payloadJson: string): ParsedTransactionPayload {
  try {
    return parseTransactionPayload((JSON.parse(payloadJson) as { payload: string }).payload);
  } catch (error) {
    if (error instanceof MalformedPayloadError)
      throw new InvalidCallsignClaimError(`signedClaimPayload: ${error.message}`);
    throw error;
  }
}

/**
 * Checks that `payloadJson` is exactly a callsign self-claim as `client/transactionBuilder.ts`'s
 * `buildCallsignClaimTransaction` builds it, before it is relayed: a v3 aggregate complete on this
 * network with a valid signature and no cosignatures, whose only embedded transaction is a version-1
 * account metadata entry signed by the aggregate's signer, targeting the signer's own address, under
 * the key of the callsign in its strictly decoded value, as a new entry; enough fee for its size; a
 * deadline the node accepts. When the HTTP request was signature-verified, its signer must be the
 * claim's signer. Anything else is refused, so the relay can't be used to announce arbitrary
 * transactions (the node would also judge the fee and deadline — this only fails earlier and clearly).
 */
export function assertCallsignClaimSubmission(
  payloadJson: string,
  context: ClaimSubmissionContext,
  expectedSignerPublicKey?: string,
): ValidatedCallsignClaim {
  return assertClaimFeeAndDeadline(assertCallsignClaimShape(payloadJson, context, expectedSignerPublicKey), context);
}

/**
 * The part of {@link assertCallsignClaimSubmission} that needs no fresh node data — everything but
 * the fee and deadline — so `POST /callsigns/claims` refuses junk before it costs any node request.
 */
export function assertCallsignClaimShape(
  payloadJson: string,
  context: ClaimNetworkContext,
  expectedSignerPublicKey?: string,
): ShapeCheckedCallsignClaim {
  const aggregate = parseClaimPayload(payloadJson);
  if (aggregate.type !== TRANSACTION_TYPE.aggregateComplete) {
    throw new InvalidCallsignClaimError('signedClaimPayload is not an aggregate complete transaction');
  }
  const networkByte = NETWORK_BYTES[context.network];
  if (transactionNetwork(aggregate) !== networkByte) {
    throw new InvalidCallsignClaimError(`signedClaimPayload is not for this server's network (${context.network})`);
  }
  if (!verifyTransactionSignature(aggregate, context.generationHashSeed)) {
    throw new InvalidCallsignClaimError('signedClaimPayload has an invalid signature for this network');
  }
  let embedded;
  try {
    embedded = embeddedTransactions(aggregate);
  } catch (error) {
    if (error instanceof MalformedPayloadError)
      throw new InvalidCallsignClaimError(`signedClaimPayload: ${error.message}`);
    throw error;
  }
  const [metadata] = embedded;
  if (embedded.length !== 1 || metadata.kind !== 'accountMetadata') {
    throw new InvalidCallsignClaimError('signedClaimPayload must embed exactly one account metadata transaction');
  }
  if (metadata.version !== 1 || metadata.network !== networkByte) {
    throw new InvalidCallsignClaimError('the embedded metadata transaction has an unexpected version or network');
  }
  if (metadata.signerPublicKey !== aggregate.signerPublicKey) {
    throw new InvalidCallsignClaimError('the embedded metadata transaction must be signed by the aggregate signer');
  }
  if (metadata.targetAddress !== publicKeyToAddressHex(aggregate.signerPublicKey, networkByte)) {
    throw new InvalidCallsignClaimError("a self-claim must be written to the signer's own account");
  }
  let callsign: string;
  try {
    const claim = decodeCallsignClaimStrict(metadata.value);
    if (claim.network !== context.network) throw new Error(`it is for ${claim.network}`);
    callsign = claim.callsign;
  } catch (error) {
    throw new InvalidCallsignClaimError(
      `the claim value is invalid: ${error instanceof Error ? error.message : 'undecodable'}`,
    );
  }
  if (metadata.scopedMetadataKey !== callsignClaimKey(callsign)) {
    throw new InvalidCallsignClaimError('the metadata key does not match the claimed callsign');
  }
  if (metadata.valueSizeDelta !== metadata.value.length) {
    throw new InvalidCallsignClaimError('only new claims are accepted (value size delta must equal the value length)');
  }
  if (expectedSignerPublicKey !== undefined && aggregate.signerPublicKey !== expectedSignerPublicKey.toUpperCase()) {
    throw new InvalidCallsignClaimError('signedClaimPayload was not signed by the authenticated request signer');
  }
  return {
    claim: {
      transactionHash: computeTransactionHash(aggregate, context.generationHashSeed),
      signerPublicKey: aggregate.signerPublicKey,
      callsign,
    },
    fee: aggregate.fee,
    size: aggregate.bytes.length,
    deadline: aggregate.deadline,
  };
}

/** The rest of {@link assertCallsignClaimSubmission}: the fee and deadline, against fresh node data. */
export function assertClaimFeeAndDeadline<T = ValidatedCallsignClaim>(
  checked: { claim: T; fee: bigint; size: number; deadline: bigint },
  context: ClaimTimingContext,
  field = 'signedClaimPayload',
): T {
  if (checked.fee < BigInt(checked.size) * context.minFeeMultiplier) {
    throw new InvalidCallsignClaimError(`${field} fee is below the network minimum for its size`);
  }
  const now = context.networkTimeMs;
  if (checked.deadline <= now || checked.deadline > now + context.maxTransactionLifetimeMs) {
    throw new InvalidCallsignClaimError(
      `${field} deadline is in the past or beyond the network maximum ahead of network time (check the client clock)`,
    );
  }
  return checked.claim;
}

/** Announces an already validated claim (an aggregate complete) to the node. */
export async function relayCallsignClaim(payloadJson: string): Promise<void> {
  await announceTransaction(payloadJson);
}

/** Entries read per lookup (one node page); a full page means more may exist. */
export const CLAIM_LOOKUP_PAGE_SIZE = 100;
/** Claims returned per lookup (each costs one account lookup on the node). */
export const MAX_CLAIMS_PER_LOOKUP = 10;

export interface CallsignClaimEntry {
  /** The claiming account's raw 24-byte address (uppercase hex). */
  address: string;
  /** The account's public key (uppercase hex), checked to derive `address`. */
  publicKey: string;
  /** The claim's metadata value (uppercase hex), for the client to decode itself. */
  value: string;
}

export interface CallsignLookupResult {
  callsign: string;
  /** The claim key as used in the node's `/metadata` query (16 hex digits). */
  scopedMetadataKey: string;
  claims: CallsignClaimEntry[];
  /** True when there may be more claims than were examined or returned. */
  truncated: boolean;
}

const HEX_PATTERN = /^(?:[0-9a-fA-F]{2})*$/;
const PUBLIC_KEY_PATTERN = /^[0-9a-fA-F]{64}$/;

/**
 * Lists the self-claims for `callsign` (canonical form, no `/` designators): account metadata
 * entries under the callsign's claim key whose source and target are the same account and whose
 * value strictly decodes as a claim of exactly this callsign on this server's network, each with the
 * account's public key (which must derive the address). Best-effort: one node page, at most
 * {@link MAX_CLAIMS_PER_LOOKUP} claims, `truncated` otherwise. Unverified: the CLI re-checks each
 * entry and never treats a self-claim as proof of anything (design study §3.6).
 */
export async function lookupCallsign(rawCallsign: string): Promise<CallsignLookupResult> {
  const callsign = canonicalCallsign(rawCallsign);
  const keyHex = metadataKeyHex(callsignClaimKey(callsign));
  const [page, network] = await Promise.all([
    listAccountMetadata(keyHex, CLAIM_LOOKUP_PAGE_SIZE),
    getNetworkIdentifier(),
  ]);
  const entries = Array.isArray(page.data) ? page.data : [];
  let truncated = entries.length >= CLAIM_LOOKUP_PAGE_SIZE;
  const candidates: { address: string; value: string }[] = [];
  for (const item of entries) {
    // The node's answer is untrusted shape-wise: a non-object element is skipped, not a 500.
    if (typeof item !== 'object' || item === null) continue;
    const entry = (item as MetadataEntryJson).metadataEntry;
    if (typeof entry !== 'object' || entry === null) continue;
    const source = normalizeAddressHex(entry.sourceAddress);
    const target = normalizeAddressHex(entry.targetAddress);
    if (source === undefined || source !== target) continue; // not a self-claim
    if (typeof entry.scopedMetadataKey !== 'string' || entry.scopedMetadataKey.toUpperCase() !== keyHex) continue;
    if (typeof entry.value !== 'string' || !HEX_PATTERN.test(entry.value)) continue;
    try {
      const claim = decodeCallsignClaimStrict(Buffer.from(entry.value, 'hex'));
      if (claim.callsign !== callsign || claim.network !== network) continue;
    } catch {
      continue;
    }
    candidates.push({ address: source, value: entry.value.toUpperCase() });
  }
  if (candidates.length > MAX_CLAIMS_PER_LOOKUP) {
    candidates.length = MAX_CLAIMS_PER_LOOKUP;
    truncated = true;
  }
  const networkByte = NETWORK_BYTES[network];
  const resolved = await Promise.allSettled(
    candidates.map(async ({ address, value }) => {
      // The node's /accounts/{accountId} accepts an address only in base32 (hex gets 409).
      const info = await getAccountInfo(addressHexToBase32(address));
      const publicKey = info.account?.publicKey;
      if (typeof publicKey !== 'string' || !PUBLIC_KEY_PATTERN.test(publicKey)) return undefined;
      if (publicKeyToAddressHex(publicKey, networkByte) !== address) return undefined;
      return { address, publicKey: publicKey.toUpperCase(), value };
    }),
  );
  const claims: CallsignClaimEntry[] = [];
  for (const result of resolved) {
    if (result.status === 'fulfilled') {
      if (result.value) claims.push(result.value);
    } else if (!(result.reason instanceof SymbolRestError && result.reason.status === 404)) {
      // The claim may well be genuine; a list missing it must say so.
      truncated = true;
    }
  }
  return { callsign, scopedMetadataKey: keyHex, claims, truncated };
}
