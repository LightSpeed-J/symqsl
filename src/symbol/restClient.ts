import { config } from '../config.js';

export type TransactionGroup = 'confirmed' | 'unconfirmed' | 'partial' | 'failed';

export interface TransactionStatus {
  group: TransactionGroup;
  code?: string;
  hash: string;
  height?: string;
}

/**
 * Thrown when the Symbol REST gateway returns a non-2xx response; `status` mirrors its HTTP status.
 * The message reaches API clients (src/app.ts), so it is fixed text; `detail` (the request and the
 * start of the node's answer) is for the server's log only (TODO-090).
 */
export class SymbolRestError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly detail?: string,
    /** The status the node itself answered (`status` differs from it for 401/407 and below 400, which become 502). */
    public readonly nodeStatus?: number,
  ) {
    super(message);
    this.name = 'SymbolRestError';
  }
}

const REST_TIMEOUT_MS = 10_000;
/** The form of a node's transaction status code (`Success`, `Failure_Core_Insufficient_Balance`...). */
export const NODE_STATUS_CODE_PATTERN = /^[A-Za-z0-9_]{1,100}$/;
/**
 * The largest node response read. The biggest expected ones are pages of up to 100 transactions;
 * a node (or anything in front of it) sending more must not make the server buffer it all (TODO-090).
 */
export const MAX_NODE_RESPONSE_BYTES = 4 * 1024 * 1024;
/** How much of a node's error body is read, and how much of that goes into `SymbolRestError.detail`. */
const MAX_ERROR_BODY_BYTES = 64 * 1024;
const MAX_ERROR_DETAIL_LENGTH = 300;

/**
 * `text` with C0/C1 control characters (line breaks, terminal escapes), the Unicode line and
 * paragraph separators, the bidirectional marks and controls and the zero-width characters replaced
 * by spaces.
 */
function oneLine(text: string): string {
  return Array.from(text, (char) => {
    const code = char.charCodeAt(0);
    const hidden =
      code < 0x20 ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029 ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069) ||
      (code >= 0x200b && code <= 0x200f) ||
      code === 0x061c ||
      code === 0xfeff;
    return hidden ? ' ' : char;
  }).join('');
}

/**
 * Reads at most `limit` bytes of `response`'s body as UTF-8. Beyond that it throws a 502, or with
 * `truncate` returns what was read so far.
 */
async function readBoundedText(
  response: Response,
  what: string,
  limit = MAX_NODE_RESPONSE_BYTES,
  truncate = false,
): Promise<string> {
  if (!response.body) return '';
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      if (truncate) {
        chunks.push(value.subarray(0, value.byteLength - (total - limit)));
        break;
      }
      throw new SymbolRestError(
        502,
        'the Symbol node answered with too much data',
        `${what}: response over ${limit} bytes`,
      );
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

async function restRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${config.symbolNodeUrl}${path}`, {
    // Bounds how long any request handler can be held by a slow or unresponsive node
    // (security-critic finding, TODO-032 round 1, Low).
    signal: AbortSignal.timeout(REST_TIMEOUT_MS),
    ...init,
    // A REST gateway never needs to redirect; following one would resend request bodies to, and read
    // answers from, wherever the node (or a proxy) points (TODO-090). The TypeError counts as transient.
    redirect: 'error',
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  });

  const what = `Symbol REST ${init?.method ?? 'GET'} ${path}`;
  if (!response.ok) {
    // The node's text goes to the log only, cut short and on one line: it is not ours to pass on, and
    // can be large or contain anything (TODO-090).
    let body: string;
    try {
      body = await readBoundedText(response, what, MAX_ERROR_BODY_BYTES, true);
    } catch {
      body = '(unreadable)';
    }
    const excerpt = oneLine(body).slice(0, MAX_ERROR_DETAIL_LENGTH);
    // 401/407 would read as symqsl's own authentication refusal, anything below 400 makes no sense
    // as an error: those become 502 (TODO-090).
    const status = response.status >= 400 && response.status !== 401 && response.status !== 407 ? response.status : 502;
    throw new SymbolRestError(
      status,
      `the Symbol node answered HTTP ${response.status}`,
      `${what} failed (${response.status}): ${excerpt}`,
      response.status,
    );
  }

  if (response.status === 202 || response.status === 204) {
    await response.body?.cancel();
    return undefined as T;
  }
  const text = await readBoundedText(response, what);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new SymbolRestError(502, 'the Symbol node did not answer as expected', `${what}: response is not JSON`);
  }
}

/** Announces a normal or aggregate *complete* transaction. Body is the JSON string from `attachSignature`. */
export function announceTransaction(payloadJson: string): Promise<void> {
  return restRequest('/transactions', { method: 'PUT', body: payloadJson });
}

/** Announces an aggregate *bonded* transaction, which is held pending until it collects all cosignatures. */
export function announcePartialTransaction(payloadJson: string): Promise<void> {
  return restRequest('/transactions/partial', { method: 'PUT', body: payloadJson });
}

export interface CosignatureJson {
  version: string;
  signerPublicKey: string;
  signature: string;
  parentHash: string;
}

/** Announces a cosignature for a pending aggregate bonded transaction. */
export function announceCosignature(cosignature: CosignatureJson): Promise<void> {
  return restRequest('/transactions/cosignature', { method: 'PUT', body: JSON.stringify(cosignature) });
}

export function getTransactionStatus(hash: string): Promise<TransactionStatus> {
  return restRequest(`/transactionStatus/${hash}`);
}

export function getConfirmedTransaction(hash: string): Promise<Record<string, unknown>> {
  return restRequest(`/transactions/confirmed/${hash}`);
}

export interface ConfirmedTransactionPage {
  /** Untrusted shape: each element is checked by the caller. */
  data?: unknown[];
}

/**
 * One page of confirmed transactions matching `filter` (the gateway's `/transactions/confirmed`
 * query: e.g. `type`, `signerPublicKey`, `recipientAddress` — base32 only — and `embedded`),
 * newest first.
 */
export function searchConfirmedTransactions(
  filter: Record<string, string>,
  pageSize: number,
): Promise<ConfirmedTransactionPage> {
  const query = new URLSearchParams({ ...filter, pageSize: String(pageSize), order: 'desc' });
  return restRequest(`/transactions/confirmed?${query.toString()}`);
}

export interface PartialTransactionPage {
  data?: { meta?: { hash?: unknown } }[];
}

/**
 * Lists aggregate bonded transactions waiting for cosignatures that involve `address` (as signer,
 * embedded signer, or recipient), newest first, one page of up to `pageSize` entries.
 */
export function listPartialTransactions(
  address: string,
  pageSize: number,
  pageNumber = 1,
): Promise<PartialTransactionPage> {
  const query = new URLSearchParams({
    address,
    pageSize: String(pageSize),
    pageNumber: String(pageNumber),
    order: 'desc',
  });
  return restRequest(`/transactions/partial?${query.toString()}`);
}

/** Fetches an aggregate bonded transaction still waiting for cosignatures (404 once it leaves the partial pool). */
export function getPartialTransaction(hash: string): Promise<Record<string, unknown>> {
  return restRequest(`/transactions/partial/${hash}`);
}

export interface NodeTime {
  communicationTimestamps?: { sendTimestamp?: string; receiveTimestamp?: string };
}

/** The node's current network time (ms since the network's epoch, as decimal strings). */
export function getNodeTime(): Promise<NodeTime> {
  return restRequest('/node/time');
}

export interface NetworkFees {
  averageFeeMultiplier: number;
  medianFeeMultiplier: number;
  highestFeeMultiplier: number;
  lowestFeeMultiplier: number;
  minFeeMultiplier: number;
}

export function getTransactionFees(): Promise<NetworkFees> {
  return restRequest('/network/fees/transaction');
}

export interface NetworkProperties {
  // Optional in the type because symqsl can't control the node's response shape — see
  // `getGenerationHashSeed`, which turns its absence into a clear error rather than a TypeError.
  network?: { identifier?: string; generationHashSeed?: string };
  chain: { currencyMosaicId: string; maxTransactionLifetime?: string; blockGenerationTargetTime?: string };
  plugins?: { aggregate?: { maxBondedTransactionLifetime?: string }; transfer?: { maxMessageSize?: string } };
}

export function getNetworkProperties(): Promise<NetworkProperties> {
  return restRequest('/network/properties');
}

export interface MetadataEntryJson {
  metadataEntry?: {
    sourceAddress?: unknown;
    targetAddress?: unknown;
    scopedMetadataKey?: unknown;
    metadataType?: unknown;
    value?: unknown;
  };
}

export interface MetadataPage {
  /** Untrusted shape: each element is expected to be a {@link MetadataEntryJson} but is checked. */
  data?: unknown[];
}

/** One page of account metadata entries (any source/target) stored under `scopedMetadataKeyHex`. */
export function listAccountMetadata(scopedMetadataKeyHex: string, pageSize: number): Promise<MetadataPage> {
  const query = new URLSearchParams({
    scopedMetadataKey: scopedMetadataKeyHex,
    metadataType: '0',
    pageSize: String(pageSize),
  });
  return restRequest(`/metadata?${query.toString()}`);
}

export interface AccountInfoJson {
  account?: { address?: unknown; publicKey?: unknown };
}

/**
 * The node's account state for `address`, which must be in base32 form (the gateway answers 409 to
 * a hex address); 404 if the account has never appeared on chain.
 */
export function getAccountInfo(address: string): Promise<AccountInfoJson> {
  return restRequest(`/accounts/${address}`);
}
