import type { KeyPair } from 'symbol-sdk/symbol';
import type { QslCardView } from '../src/qsl/types.js';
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

async function apiRequest<T>(baseUrl: string, path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  });

  if (!response.ok) {
    const body = await response.text();
    throw new SymqslApiError(
      response.status,
      `symqsl ${init?.method ?? 'GET'} ${path} failed (${response.status}): ${body}`,
    );
  }
  return response.json() as Promise<T>;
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
  /** Absent from servers older than mainnet support, which were testnet-only. */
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
  const headers = buildSignedHeaders({ method: 'POST', path: '/qsl', body, keyPair });
  return apiRequest(baseUrl, '/qsl', { method: 'POST', body, headers });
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
  const headers = buildSignedHeaders({ method: 'POST', path, body, keyPair });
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
  return apiRequest(baseUrl, `/qsl/pending?${new URLSearchParams({ address }).toString()}`);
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
  return apiRequest(baseUrl, `/callsigns/${encodeURIComponent(callsign)}`, signal ? { signal } : undefined);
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
  const headers = buildSignedHeaders({ method: 'POST', path: '/callsigns/claims', body, keyPair });
  return apiRequest(baseUrl, '/callsigns/claims', { method: 'POST', body, headers });
}
