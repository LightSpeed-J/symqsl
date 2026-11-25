import type { KeyPair } from 'symbol-sdk/symbol';
import { apiRequest, QSL_SUBMIT_TIMEOUT_MS } from './apiClient.js';
import { buildSignedHeaders } from './httpSignature.js';
import type { CosignatureJson } from './transactionBuilder.js';

// The requests to symqsl's API that are signed with the account key (RFC 9421 subset,
// external design §1.1). Kept apart from apiClient.ts's unsigned reads, so read-only commands
// never load request signing (TODO-066, design study §5.1).

/**
 * Request-signature headers for a POST to `path` on `baseUrl`'s server, signed for that server's
 * authority (TODO-029): the one place the client decides which server a signature is for.
 */
function signedPostHeaders(baseUrl: string, path: string, body: string, keyPair: KeyPair) {
  return buildSignedHeaders({ method: 'POST', authority: new URL(baseUrl).host, path, body, keyPair });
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
