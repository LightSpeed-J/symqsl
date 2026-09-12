import type { QslCardData } from '../qsl/types.js';

/** Thrown for malformed request input; the app error handler maps this to HTTP 400. */
export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

const HEX_KEY_PATTERN = /^[0-9a-fA-F]{64}$/;

export function requireHexKey(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || !HEX_KEY_PATTERN.test(value)) {
    throw new ValidationError(`${fieldName} must be a 64-character hex string`);
  }
  return value;
}

const REQUIRED_QSL_DATA_FIELDS: Array<keyof QslCardData> = [
  'fromCallsign',
  'toCallsign',
  'qsoDateTimeUtc',
  'band',
  'mode',
  'rstSent',
  'rstReceived',
];

export function requireQslCardData(value: unknown): QslCardData {
  if (typeof value !== 'object' || value === null) {
    throw new ValidationError('qslData is required');
  }
  const data = value as Record<string, unknown>;
  for (const field of REQUIRED_QSL_DATA_FIELDS) {
    if (typeof data[field] !== 'string' || data[field] === '') {
      throw new ValidationError(`qslData.${field} is required`);
    }
  }
  return data as unknown as QslCardData;
}
