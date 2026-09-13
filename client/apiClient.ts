import type { QslCardView } from '../src/qsl/types.js';
import type { CosignatureJson } from './transactionBuilder.js';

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

/** Submits an already built-and-signed QSL card for symqsl to announce to the Symbol network. */
export function submitQslCard(baseUrl: string, input: SubmitQslCardInput): Promise<SubmitQslCardResult> {
  return apiRequest(baseUrl, '/qsl', {
    method: 'POST',
    body: JSON.stringify({
      signedHashLockPayload: JSON.parse(input.signedHashLockPayload) as SignedPayloadJson,
      signedAggregatePayload: JSON.parse(input.signedAggregatePayload) as SignedPayloadJson,
      aggregateTransactionHash: input.aggregateTransactionHash,
      hashLockTransactionHash: input.hashLockTransactionHash,
    }),
  });
}

/** Submits an already built-and-signed approval cosignature for a pending QSL card. */
export function submitApproval(
  baseUrl: string,
  aggregateTransactionHash: string,
  cosignature: CosignatureJson,
): Promise<void> {
  return apiRequest(baseUrl, `/qsl/${aggregateTransactionHash}/approve`, {
    method: 'POST',
    body: JSON.stringify({ cosignature }),
  });
}

export function getQslCard(baseUrl: string, aggregateTransactionHash: string): Promise<QslCardView> {
  return apiRequest(baseUrl, `/qsl/${aggregateTransactionHash}`);
}
