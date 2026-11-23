import type { KeyPair } from 'symbol-sdk/symbol';
import type { QslCardView } from '../src/qsl/types.js';
import type { ConfirmedAttestationFields, ConfirmedRevocationFields } from './attestationBuilder.js';
import { displaySafeLine } from './displaySafe.js';
import type { BalanceAnswer, TransactionStatusAnswer } from './chainStatus.js';
import { buildSignedHeaders } from './httpSignature.js';
import type { CosignatureJson, PendingQslCardFields } from './transactionBuilder.js';

/** Thrown when the symqsl server returns a non-2xx response; `status` mirrors its HTTP status. */
export class SymqslApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'SymqslApiError';
  }
}

/** How long a request to the symqsl server may take by default (TODO-058 (5)). */
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
/**
 * `POST /qsl` waits on the server for the hash lock to confirm (up to about a minute) and then
 * relays the aggregate with retries, so it gets much longer.
 */
const QSL_SUBMIT_TIMEOUT_MS = 300_000;
/**
 * `GET /qsl/pending` may read up to 3 pages and 60 cards from the node one batch after another
 * (each node call bounded at 10s), and `GET /callsigns/:callsign` a page plus up to 10 accounts, so
 * a slow node can take well over the default before the server answers with `truncated`.
 */
const SLOW_READ_TIMEOUT_MS = 180_000;
/** The largest response body read from the server; a hostile server can't make the CLI buffer more. */
export const MAX_RESPONSE_BYTES = 1024 * 1024;
/** How much of a server's error body goes into an error message (escaped onto one line). */
const MAX_ERROR_BODY_LENGTH = 500;

/** Reads at most `MAX_RESPONSE_BYTES` of `response`'s body as UTF-8, or throws. */
async function readBoundedText(response: Response, what: string): Promise<string> {
  if (!response.body) return '';
  // Typed explicitly: the DOM and Node typings of `fetch` disagree on the stream's chunk type.
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new Error(`${what}: the server's response is larger than ${MAX_RESPONSE_BYTES} bytes; giving up`);
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/**
 * Request-signature headers for a POST to `path` on `baseUrl`'s server, signed for that server's
 * authority (TODO-029): the one place the client decides which server a signature is for.
 */
function signedPostHeaders(baseUrl: string, path: string, body: string, keyPair: KeyPair) {
  return buildSignedHeaders({ method: 'POST', authority: new URL(baseUrl).host, path, body, keyPair });
}

export async function apiRequest<T>(
  baseUrl: string,
  path: string,
  init?: RequestInit,
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
): Promise<T> {
  const what = `symqsl ${init?.method ?? 'GET'} ${path}`;
  // A caller's own signal (e.g. claim's shorter per-poll limit) applies together with the default.
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  let response: Response;
  let text: string;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      ...init,
      signal,
      headers: { 'Content-Type': 'application/json', ...init?.headers },
    });
    text = await readBoundedText(response, what);
  } catch (error) {
    if (timeout.aborted) {
      throw new Error(`${what}: no answer from the server within ${timeoutMs / 1000}s`, { cause: error });
    }
    throw error;
  }

  if (!response.ok) {
    // The body is the server's text: one escaped line, cut short, so it can't pass for further CLI
    // output (TODO-035 (5)).
    throw new SymqslApiError(
      response.status,
      `${what} failed (${response.status}): ${displaySafeLine(text, MAX_ERROR_BODY_LENGTH)}`,
    );
  }
  try {
    return JSON.parse(text) as T;
  } catch (error) {
    // Not the parser's message, which would quote the server's text.
    throw new Error(`${what}: the server's answer is not valid JSON`, { cause: error });
  }
}

export interface NetworkParams {
  currencyMosaicId: string;
  feeMultiplier: string;
  hashLockAmountXym: number;
  hashLockDurationBlocks: string;
  maxApprovalWindowHours: number;
  blockGenerationTargetSeconds: number;
  /** Absent from servers older than TODO-037; the client then assumes Symbol's default (1024). */
  maxMessageSize?: number;
  /** Absent from servers older than mainnet support; the CLI refuses such a server (TODO-064 (7)). */
  network?: string;
}

/** Fetches the network/config parameters needed to build a hash lock + QSL aggregate transaction. */
export function getNetworkParams(baseUrl: string): Promise<NetworkParams> {
  return apiRequest(baseUrl, '/network/params');
}

export interface SubmitQslCardInput {
  signedHashLockPayload: string;
  signedAggregatePayload: string;
  aggregateTransactionHash: string;
  hashLockTransactionHash: string;
}

export interface SubmitQslCardResult {
  aggregateTransactionHash: string;
  hashLockTransactionHash: string;
}

/** The JSON shape `facade.transactionFactory.static.attachSignature(...)` produces. */
interface SignedPayloadJson {
  payload: string;
}

/**
 * Submits an already built-and-signed QSL card for symqsl to announce to the Symbol network. Also
 * signs the HTTP request itself (RFC 9421 subset) with the same account key, per
 * docs/external-design/external-design.md §1.1.
 */
export function submitQslCard(
  baseUrl: string,
  input: SubmitQslCardInput,
  keyPair: KeyPair,
): Promise<SubmitQslCardResult> {
  const body = JSON.stringify({
    signedHashLockPayload: JSON.parse(input.signedHashLockPayload) as SignedPayloadJson,
    signedAggregatePayload: JSON.parse(input.signedAggregatePayload) as SignedPayloadJson,
    aggregateTransactionHash: input.aggregateTransactionHash,
    hashLockTransactionHash: input.hashLockTransactionHash,
  });
  const headers = signedPostHeaders(baseUrl, '/qsl', body, keyPair);
  return apiRequest(baseUrl, '/qsl', { method: 'POST', body, headers }, QSL_SUBMIT_TIMEOUT_MS);
}

/** Submits an already built-and-signed approval cosignature for a pending QSL card, also
 * request-signing with the cosigner's key (see `submitQslCard`). */
export function submitApproval(
  baseUrl: string,
  aggregateTransactionHash: string,
  cosignature: CosignatureJson,
  keyPair: KeyPair,
): Promise<void> {
  const path = `/qsl/${aggregateTransactionHash}/approve`;
  const body = JSON.stringify({ cosignature });
  const headers = signedPostHeaders(baseUrl, path, body, keyPair);
  return apiRequest(baseUrl, path, { method: 'POST', body, headers });
}

/** Fetches what the approving CLI needs to check a pending QSL card before cosigning it (TODO-032). */
export function getPendingQslCard(baseUrl: string, aggregateTransactionHash: string): Promise<PendingQslCardFields> {
  return apiRequest(baseUrl, `/qsl/${aggregateTransactionHash}/pending`);
}

/** Lists QSL cards waiting for approval that involve `address` (TODO-040). Untrusted: verify each. */
export function listPendingQslCards(
  baseUrl: string,
  address: string,
): Promise<{ cards: PendingQslCardFields[]; truncated: boolean }> {
  return apiRequest(
    baseUrl,
    `/qsl/pending?${new URLSearchParams({ address }).toString()}`,
    undefined,
    SLOW_READ_TIMEOUT_MS,
  );
}

export function getQslCard(baseUrl: string, aggregateTransactionHash: string): Promise<QslCardView> {
  return apiRequest(baseUrl, `/qsl/${aggregateTransactionHash}`);
}

export interface AccountRegistrationChallenge {
  challengeId: string;
  nonce: string;
  expiresAt: string;
}

export interface AccountRegistrationResult {
  publicKey: string;
  tier: string;
  status: string;
}

/** Requests a proof-of-possession challenge for `publicKey` (unsigned — no established identity
 * exists yet to sign a request with; proof-of-possession happens at the body level in `confirm`). */
export function registerAccountChallenge(baseUrl: string, publicKey: string): Promise<AccountRegistrationChallenge> {
  return apiRequest(baseUrl, '/accounts', { method: 'POST', body: JSON.stringify({ publicKey }) });
}

/** Submits a signature over a challenge's `nonce` to activate the account. */
export function confirmAccountChallenge(
  baseUrl: string,
  challengeId: string,
  signature: string,
): Promise<AccountRegistrationResult> {
  return apiRequest(baseUrl, `/accounts/${challengeId}/confirm`, {
    method: 'POST',
    body: JSON.stringify({ signature }),
  });
}

/** One self-claim as `GET /callsigns/:callsign` reports it. Untrusted: verify before use. */
export interface CallsignClaimEntry {
  address: string;
  publicKey: string;
  value: string;
}

export interface CallsignLookupResult {
  callsign: string;
  scopedMetadataKey: string;
  claims: CallsignClaimEntry[];
  truncated: boolean;
}

/** Lists the self-claims for a canonical callsign (TODO-049). Unsigned: claims are public. */
export function lookupCallsign(baseUrl: string, callsign: string, signal?: AbortSignal): Promise<CallsignLookupResult> {
  return apiRequest(
    baseUrl,
    `/callsigns/${encodeURIComponent(callsign)}`,
    signal ? { signal } : undefined,
    SLOW_READ_TIMEOUT_MS,
  );
}

export interface SubmitCallsignClaimResult {
  transactionHash: string;
  signerPublicKey: string;
  callsign: string;
  state: string;
}

/** Submits a built-and-signed callsign self-claim, request-signed with the same key (see `submitQslCard`). */
export function submitCallsignClaim(
  baseUrl: string,
  signedClaimPayload: string,
  keyPair: KeyPair,
): Promise<SubmitCallsignClaimResult> {
  const body = JSON.stringify({ signedClaimPayload: JSON.parse(signedClaimPayload) as SignedPayloadJson });
  const headers = signedPostHeaders(baseUrl, '/callsigns/claims', body, keyPair);
  return apiRequest(baseUrl, '/callsigns/claims', { method: 'POST', body, headers });
}

/** The node's status of any transaction, as `GET /transactions/:hash/status` reports it (TODO-058). */
export function getTransactionStatus(
  baseUrl: string,
  hash: string,
  signal?: AbortSignal,
): Promise<TransactionStatusAnswer> {
  return apiRequest(baseUrl, `/transactions/${encodeURIComponent(hash)}/status`, signal ? { signal } : undefined);
}

/** An account's network-currency balance, as `GET /balances/:address` reports it (TODO-058). */
export function getBalance(baseUrl: string, address: string): Promise<BalanceAnswer> {
  return apiRequest(baseUrl, `/balances/${encodeURIComponent(address)}`);
}

export interface SubmitDirectoryTransactionResult {
  transactionHash: string;
  callsign: string;
  state: string;
}

/** Submits an attestation the station has cosigned, request-signed with the station's key (TODO-023). */
export function submitAttestation(
  baseUrl: string,
  signedAttestationPayload: string,
  keyPair: KeyPair,
): Promise<SubmitDirectoryTransactionResult> {
  const body = JSON.stringify({ signedAttestationPayload: JSON.parse(signedAttestationPayload) as SignedPayloadJson });
  const headers = signedPostHeaders(baseUrl, '/callsigns/attestations', body, keyPair);
  return apiRequest(baseUrl, '/callsigns/attestations', { method: 'POST', body, headers });
}

/** Submits an attestor's revocation, request-signed with the attestor's key (TODO-023). */
export function submitRevocation(
  baseUrl: string,
  signedRevocationPayload: string,
  keyPair: KeyPair,
): Promise<SubmitDirectoryTransactionResult> {
  const body = JSON.stringify({ signedRevocationPayload: JSON.parse(signedRevocationPayload) as SignedPayloadJson });
  const headers = signedPostHeaders(baseUrl, '/callsigns/revocations', body, keyPair);
  return apiRequest(baseUrl, '/callsigns/revocations', { method: 'POST', body, headers });
}

/** One attestor's attestations of and revocations to one station. Untrusted: verify every entry. */
export interface AttestationLookupResult {
  attestations: ConfirmedAttestationFields[];
  attestationsTruncated: boolean;
  revocations: ConfirmedRevocationFields[];
  revocationsTruncated: boolean;
}

export function lookupAttestations(
  baseUrl: string,
  stationPublicKey: string,
  attestorPublicKey: string,
): Promise<AttestationLookupResult> {
  const query = new URLSearchParams({ station: stationPublicKey, attestor: attestorPublicKey });
  return apiRequest(baseUrl, `/callsigns/attestations?${query.toString()}`, undefined, SLOW_READ_TIMEOUT_MS);
}
