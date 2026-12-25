import { SEARCH_HEIGHT_PATTERN } from '../directory/attestation.js';
import type { CosignatureJson } from '../symbol/restClient.js';

/** Thrown for malformed request input; the app error handler maps this to HTTP 400. */
export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

/** Normalizes a request body to a plain object, since a missing/empty body leaves `req.body` undefined. */
export function requestBody(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

const HEX_KEY_PATTERN = /^[0-9a-fA-F]{64}$/;
const HEX_SIGNATURE_PATTERN = /^[0-9a-fA-F]{128}$/;

export function requireHexKey(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || !HEX_KEY_PATTERN.test(value)) {
    throw new ValidationError(`${fieldName} must be a 64-character hex string`);
  }
  return value;
}

/** Validates a 128-character hex signature field (e.g. an account-registry confirmation signature). */
export function requireHexSignatureField(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || !HEX_SIGNATURE_PATTERN.test(value)) {
    throw new ValidationError(`${fieldName} must be a 128-character hex string`);
  }
  return value;
}

/**
 * Validates the shape of a client-signed transaction payload (the JSON object produced by
 * `attachSignature` on the client — `{"payload": "<hex>"}`). symqsl only relays this to the
 * Symbol REST gateway, so it doesn't need to parse the payload itself beyond this shape check.
 */
export function requirePayloadObject(value: unknown, fieldName: string): string {
  if (typeof value !== 'object' || value === null || typeof (value as { payload?: unknown }).payload !== 'string') {
    throw new ValidationError(`${fieldName} must be an object with a string "payload" field`);
  }
  // Rebuilt from the one field: nothing else the caller sent is relayed to the node.
  return JSON.stringify({ payload: (value as { payload: string }).payload });
}

/** Validates the shape of a client-built detached cosignature (`buildQslApprovalCosignature(...).toJson()`). */
export function requireCosignature(value: unknown): CosignatureJson {
  if (typeof value !== 'object' || value === null) {
    throw new ValidationError('cosignature is required');
  }
  const data = value as Record<string, unknown>;
  if (typeof data.version !== 'string' || !/^[0-9]{1,20}$/.test(data.version)) {
    throw new ValidationError('cosignature.version must be a decimal string');
  }
  // Rebuilt from the four fields only: nothing else the caller sent is relayed to the node.
  return {
    version: data.version,
    signerPublicKey: requireHexKey(data.signerPublicKey, 'cosignature.signerPublicKey'),
    signature: requireHexSignatureField(data.signature, 'cosignature.signature'),
    parentHash: requireHexKey(data.parentHash, 'cosignature.parentHash'),
  };
}

/** Validates an optional block height that bounds a node search; absent stays `undefined`. */
export function optionalSearchHeight(value: unknown, fieldName: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !SEARCH_HEIGHT_PATTERN.test(value)) {
    throw new ValidationError(`${fieldName} must be a block height of 1-15 digits`);
  }
  return value;
}

// A Symbol address in its usual text form: 39 base32 characters (e.g. "TB...") for both networks.
const SYMBOL_ADDRESS_PATTERN = /^[A-Z2-7]{39}$/;

/** Validates a Symbol address query parameter, normalizing case and dropping `-` separators. */
export function requireSymbolAddress(value: unknown): string {
  const normalized = typeof value === 'string' ? value.replaceAll('-', '').toUpperCase() : '';
  if (!SYMBOL_ADDRESS_PATTERN.test(normalized)) {
    throw new ValidationError('address must be a 39-character Symbol address');
  }
  return normalized;
}
