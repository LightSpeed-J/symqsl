import { addressHexToBase32, normalizeAddressHex, publicKeyToAddressHex } from '../symbol/address.js';
import { getNetworkIdentifier, NETWORK_BYTES } from '../symbol/networkInfo.js';
import { announceTransaction, getConfirmedTransaction, searchConfirmedTransactions } from '../symbol/restClient.js';
import {
  aggregateCosignatures,
  computeTransactionHash,
  embeddedTransactions,
  MalformedPayloadError,
  parseTransactionPayload,
  topLevelTransfer,
  TRANSACTION_TYPE,
  transactionNetwork,
  verifyCosignature,
  verifyTransactionSignature,
  type ParsedTransactionPayload,
} from '../symbol/transactionPayload.js';
import {
  attestationKey,
  decodeAttestationStrict,
  decodeRevocationStrict,
  looksLikeRevocation,
  SEARCH_HEIGHT_PATTERN,
} from './attestation.js';
import { InvalidCallsignClaimError, type ClaimNetworkContext } from './directoryService.js';

// The server side of third-party attestations (TODO-023, design study §3.4/§3.5/§4.9): checking the
// shape of an attestation (an aggregate complete the attestor signed and the station cosigned) and
// of a revocation (a transfer from the attestor) before relaying them, and listing one attestor's
// confirmed attestations of and revocations to one station. The server never judges whether a
// mapping is "attested": the CLI rebuilds and verifies every entry itself, against the attestors
// its user trusts. These checks only keep the relay from announcing anything else.

export interface ValidatedAttestation {
  transactionHash: string;
  attestorPublicKey: string;
  stationPublicKey: string;
  callsign: string;
  validUntil: string;
}

export interface ValidatedRevocation {
  transactionHash: string;
  attestorPublicKey: string;
  /** The raw 24-byte recipient (station) address, uppercase hex. */
  stationAddress: string;
  callsign: string;
}

interface ShapeChecked<T> {
  claim: T;
  fee: bigint;
  size: number;
  deadline: bigint;
}

function parse(payloadJson: string, field: string): ParsedTransactionPayload {
  try {
    return parseTransactionPayload((JSON.parse(payloadJson) as { payload: string }).payload);
  } catch (error) {
    if (error instanceof MalformedPayloadError) throw new InvalidCallsignClaimError(`${field}: ${error.message}`);
    throw error;
  }
}

function fail(message: string): never {
  throw new InvalidCallsignClaimError(message);
}

/**
 * Checks that `payloadJson` is exactly an attestation as `client/attestationBuilder.ts` builds it,
 * cosigned by the station: a v3 aggregate complete on this network with a valid attestor signature;
 * one version-1 account metadata entry, signed by the attestor, written to another account, under
 * the key of its strictly decoded attestation, as a new entry; exactly one cosignature, by the
 * account written to, that verifies; and, when the HTTP request was signature-verified, that the
 * request signer is that station (the station submits what it cosigned).
 */
export function assertAttestationShape(
  payloadJson: string,
  context: ClaimNetworkContext,
  expectedSignerPublicKey?: string,
): ShapeChecked<ValidatedAttestation> {
  const aggregate = parse(payloadJson, 'signedAttestationPayload');
  if (aggregate.type !== TRANSACTION_TYPE.aggregateComplete)
    fail('signedAttestationPayload is not an aggregate complete');
  const networkByte = NETWORK_BYTES[context.network];
  if (transactionNetwork(aggregate) !== networkByte) fail(`signedAttestationPayload is not for ${context.network}`);
  if (!verifyTransactionSignature(aggregate, context.generationHashSeed)) {
    fail('signedAttestationPayload has an invalid attestor signature for this network');
  }
  let embedded;
  let cosignatures;
  try {
    embedded = embeddedTransactions(aggregate, { allowCosignatures: true });
    cosignatures = aggregateCosignatures(aggregate);
  } catch (error) {
    if (error instanceof MalformedPayloadError) fail(`signedAttestationPayload: ${error.message}`);
    throw error;
  }
  const [metadata] = embedded;
  if (embedded.length !== 1 || metadata.kind !== 'accountMetadata') {
    fail('signedAttestationPayload must embed exactly one account metadata transaction');
  }
  if (metadata.version !== 1 || metadata.network !== networkByte) {
    fail('the embedded metadata transaction has an unexpected version or network');
  }
  if (metadata.signerPublicKey !== aggregate.signerPublicKey) fail('the metadata must be signed by the attestor');
  if (metadata.targetAddress === publicKeyToAddressHex(aggregate.signerPublicKey, networkByte)) {
    fail('an attestation must be written to another account than the attestor');
  }
  let attestation;
  try {
    attestation = decodeAttestationStrict(metadata.value);
    if (attestation.network !== context.network) throw new Error(`it is for ${attestation.network}`);
  } catch (error) {
    fail(`the attestation value is invalid: ${error instanceof Error ? error.message : 'undecodable'}`);
  }
  if (metadata.scopedMetadataKey !== attestationKey(attestation.callsign, attestation.validUntil)) {
    fail('the metadata key does not match the attestation');
  }
  if (metadata.valueSizeDelta !== metadata.value.length) fail('only new attestations are accepted');
  const hash = computeTransactionHash(aggregate, context.generationHashSeed);
  const [cosignature] = cosignatures;
  if (cosignatures.length !== 1 || cosignature.version !== 0n) {
    fail('signedAttestationPayload must carry exactly one version-0 cosignature (the station)');
  }
  if (publicKeyToAddressHex(cosignature.signerPublicKey, networkByte) !== metadata.targetAddress) {
    fail('the cosignature must be by the account the attestation is written to');
  }
  if (!verifyCosignature(cosignature, hash)) fail("the station's cosignature does not verify");
  if (expectedSignerPublicKey !== undefined && cosignature.signerPublicKey !== expectedSignerPublicKey.toUpperCase()) {
    fail('signedAttestationPayload was not cosigned by the authenticated request signer');
  }
  return {
    claim: {
      transactionHash: hash,
      attestorPublicKey: aggregate.signerPublicKey,
      stationPublicKey: cosignature.signerPublicKey,
      callsign: attestation.callsign,
      validUntil: attestation.validUntil,
    },
    fee: aggregate.fee,
    size: aggregate.bytes.length,
    deadline: aggregate.deadline,
  };
}

/**
 * Checks that `payloadJson` is exactly a revocation: a version-1 transfer on this network with a
 * valid signature, no mosaics, to an address on this network, whose message strictly decodes as a
 * revocation for this network; when the HTTP request was signature-verified, its signer is the
 * attestor.
 */
export function assertRevocationShape(
  payloadJson: string,
  context: ClaimNetworkContext,
  expectedSignerPublicKey?: string,
): ShapeChecked<ValidatedRevocation> {
  const transaction = parse(payloadJson, 'signedRevocationPayload');
  if (transaction.type !== TRANSACTION_TYPE.transfer || transaction.version !== 1) {
    fail('signedRevocationPayload is not a version-1 transfer');
  }
  const networkByte = NETWORK_BYTES[context.network];
  if (transactionNetwork(transaction) !== networkByte) fail(`signedRevocationPayload is not for ${context.network}`);
  if (!verifyTransactionSignature(transaction, context.generationHashSeed)) {
    fail('signedRevocationPayload has an invalid signature for this network');
  }
  let transfer;
  try {
    transfer = topLevelTransfer(transaction);
  } catch (error) {
    if (error instanceof MalformedPayloadError) fail(`signedRevocationPayload: ${error.message}`);
    throw error;
  }
  if (transfer.mosaicCount !== 0) fail('a revocation carries no mosaics');
  if (Number.parseInt(transfer.recipientAddress.slice(0, 2), 16) !== networkByte) {
    fail('the revocation is not addressed to an account on this network');
  }
  if (transfer.recipientAddress === publicKeyToAddressHex(transaction.signerPublicKey, networkByte)) {
    fail('a revocation must be sent to another account than the attestor');
  }
  let revocation;
  try {
    revocation = decodeRevocationStrict(transfer.message);
    if (revocation.network !== context.network) throw new Error(`it is for ${revocation.network}`);
  } catch (error) {
    fail(`the revocation message is invalid: ${error instanceof Error ? error.message : 'undecodable'}`);
  }
  if (expectedSignerPublicKey !== undefined && transaction.signerPublicKey !== expectedSignerPublicKey.toUpperCase()) {
    fail('signedRevocationPayload was not signed by the authenticated request signer');
  }
  return {
    claim: {
      transactionHash: computeTransactionHash(transaction, context.generationHashSeed),
      attestorPublicKey: transaction.signerPublicKey,
      stationAddress: transfer.recipientAddress,
      callsign: revocation.callsign,
    },
    fee: transaction.fee,
    size: transaction.bytes.length,
    deadline: transaction.deadline,
  };
}

/** Announces an already validated attestation or revocation. */
export async function relayDirectoryTransaction(payloadJson: string): Promise<void> {
  await announceTransaction(payloadJson);
}

/** Entries read per search (one node page); a full page means more may exist. */
export const ATTESTATION_SEARCH_PAGE_SIZE = 100;
/** Attestations returned per lookup (each costs one more node request). */
export const MAX_ATTESTATIONS_PER_LOOKUP = 10;

export interface AttestationEntry {
  hash: string;
  height: string;
  timestamp: string;
  signerPublicKey: string;
  signature: string;
  maxFee: string;
  deadline: string;
  cosignatures: { version: string; signerPublicKey: string; signature: string }[];
  value: string;
}

export interface RevocationEntry {
  hash: string;
  height: string;
  timestamp: string;
  signerPublicKey: string;
  signature: string;
  maxFee: string;
  deadline: string;
  message: string;
}

export interface AttestationLookupResult {
  attestations: AttestationEntry[];
  /** True when there may be more attestations than were examined or returned. */
  attestationsTruncated: boolean;
  revocations: RevocationEntry[];
  /** True when there may be more revocations than were returned (the CLI then attests nothing). */
  revocationsTruncated: boolean;
}

type Json = Record<string, unknown>;
const object = (value: unknown): Json | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : undefined;
const DECIMAL = /^\d{1,20}$/;
const HEX64 = /^[0-9A-Fa-f]{64}$/;
const HEX128 = /^[0-9A-Fa-f]{128}$/;
const HEX_BYTES = /^(?:[0-9A-Fa-f]{2}){0,1024}$/;

function str(record: Json | undefined, key: string, pattern: RegExp): string | undefined {
  const value = record?.[key];
  return typeof value === 'string' && pattern.test(value) ? value.toUpperCase() : undefined;
}

/** A confirmed aggregate from the node reduced to the fields the CLI rebuilds it from, or undefined. */
function attestationEntry(hash: string, json: Json): AttestationEntry | undefined {
  const meta = object(json.meta);
  const transaction = object(json.transaction);
  if (transaction?.type !== TRANSACTION_TYPE.aggregateComplete) return undefined;
  const embedded = Array.isArray(transaction.transactions) ? transaction.transactions : [];
  if (embedded.length !== 1) return undefined;
  const inner = object(object(embedded[0])?.transaction);
  const cosignatures = Array.isArray(transaction.cosignatures) ? transaction.cosignatures : [];
  const entry = {
    hash,
    height: str(meta, 'height', DECIMAL),
    timestamp: str(meta, 'timestamp', DECIMAL),
    signerPublicKey: str(transaction, 'signerPublicKey', HEX64),
    signature: str(transaction, 'signature', HEX128),
    maxFee: str(transaction, 'maxFee', DECIMAL),
    deadline: str(transaction, 'deadline', DECIMAL),
    value: str(inner, 'value', HEX_BYTES),
    cosignatures: cosignatures.map((item) => {
      const cosignature = object(item);
      return {
        version: str(cosignature, 'version', DECIMAL),
        signerPublicKey: str(cosignature, 'signerPublicKey', HEX64),
        signature: str(cosignature, 'signature', HEX128),
      };
    }),
  };
  if (Object.values(entry).some((value) => value === undefined)) return undefined;
  if (entry.cosignatures.some((c) => Object.values(c).some((value) => value === undefined))) return undefined;
  return entry as AttestationEntry;
}

function revocationEntry(json: Json): RevocationEntry | undefined {
  const meta = object(json.meta);
  const transaction = object(json.transaction);
  const entry = {
    hash: str(meta, 'hash', HEX64),
    height: str(meta, 'height', DECIMAL),
    timestamp: str(meta, 'timestamp', DECIMAL),
    signerPublicKey: str(transaction, 'signerPublicKey', HEX64),
    signature: str(transaction, 'signature', HEX128),
    maxFee: str(transaction, 'maxFee', DECIMAL),
    deadline: str(transaction, 'deadline', DECIMAL),
    message: str(transaction, 'message', HEX_BYTES),
  };
  return Object.values(entry).some((value) => value === undefined) ? undefined : (entry as RevocationEntry);
}

/**
 * One attestor's confirmed attestations of, and revocations sent to, one station: one page of the
 * attestor's embedded account metadata transactions (kept only when written to the station's
 * address), each confirmed aggregate fetched (at most {@link MAX_ATTESTATIONS_PER_LOOKUP}), and one
 * page of the attestor's top-level transfers to the station. Best-effort and unverified: the CLI
 * rebuilds and checks every entry, and treats an incomplete revocation list as "not attested".
 *
 * `toHeight` (matching `SEARCH_HEIGHT_PATTERN`) leaves out everything confirmed after that height in
 * the node's search itself: transfers sent later with a leaked attestor key then can't fill the page.
 */
export async function lookupAttestations(
  stationPublicKey: string,
  attestorPublicKey: string,
  toHeight?: string,
): Promise<AttestationLookupResult> {
  // Rechecked here because a value out of range would silently empty the lists (see the pattern).
  if (toHeight !== undefined && !SEARCH_HEIGHT_PATTERN.test(toHeight)) throw new Error('toHeight is out of range');
  const heightFilter: Record<string, string> = toHeight === undefined ? {} : { toHeight };
  const network = await getNetworkIdentifier();
  const stationAddress = publicKeyToAddressHex(stationPublicKey, NETWORK_BYTES[network]);
  const [metadataPage, revocationPage] = await Promise.all([
    searchConfirmedTransactions(
      {
        type: String(TRANSACTION_TYPE.accountMetadata),
        embedded: 'true',
        signerPublicKey: attestorPublicKey,
        ...heightFilter,
      },
      ATTESTATION_SEARCH_PAGE_SIZE,
    ),
    searchConfirmedTransactions(
      {
        type: String(TRANSACTION_TYPE.transfer),
        signerPublicKey: attestorPublicKey,
        recipientAddress: addressHexToBase32(stationAddress),
        ...heightFilter,
      },
      ATTESTATION_SEARCH_PAGE_SIZE,
    ),
  ]);
  const metadataItems = Array.isArray(metadataPage.data) ? metadataPage.data : [];
  let attestationsTruncated = !Array.isArray(metadataPage.data) || metadataItems.length >= ATTESTATION_SEARCH_PAGE_SIZE;
  const hashes: string[] = [];
  for (const item of metadataItems) {
    const record = object(item);
    const aggregateHash = str(object(record?.meta), 'aggregateHash', HEX64);
    if (aggregateHash === undefined) continue;
    if (normalizeAddressHex(object(record?.transaction)?.targetAddress) !== stationAddress) continue;
    if (!hashes.includes(aggregateHash)) hashes.push(aggregateHash);
  }
  if (hashes.length > MAX_ATTESTATIONS_PER_LOOKUP) {
    hashes.length = MAX_ATTESTATIONS_PER_LOOKUP;
    attestationsTruncated = true;
  }
  const fetched = await Promise.allSettled(hashes.map((hash) => getConfirmedTransaction(hash)));
  const attestations: AttestationEntry[] = [];
  fetched.forEach((result, index) => {
    if (result.status === 'rejected') {
      attestationsTruncated = true;
      return;
    }
    const entry = attestationEntry(hashes[index], result.value);
    if (entry) attestations.push(entry);
  });
  const revocationItems = Array.isArray(revocationPage.data) ? revocationPage.data : undefined;
  const revocations: RevocationEntry[] = [];
  // A page of an unexpected shape, or an entry dropped as malformed, could be hiding a revocation:
  // the list is then reported incomplete, and the CLI attests nothing (design study §3.5 (4)).
  let revocationsTruncated = revocationItems === undefined || revocationItems.length >= ATTESTATION_SEARCH_PAGE_SIZE;
  for (const item of revocationItems ?? []) {
    const record = object(item);
    // An ordinary transfer (no message, or one that isn't a revocation) is not a revocation at all.
    const message = object(record?.transaction)?.message;
    if (typeof message !== 'string' || !looksLikeRevocation(message)) continue;
    const entry = record ? revocationEntry(record) : undefined;
    if (entry) revocations.push(entry);
    else revocationsTruncated = true;
  }
  return {
    attestations,
    attestationsTruncated,
    revocations,
    revocationsTruncated,
  };
}
