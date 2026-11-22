// Pure parsers for the server's environment settings (src/config.ts), kept apart so they can be
// tested without importing config.ts and its side effects. Each throws a message naming the
// setting, so a typo fails at startup instead of silently disabling a safety limit.

/** `env[name]`, or `fallback` when unset or empty. */
export function envValueOr<T>(env: NodeJS.ProcessEnv, name: string, fallback: T): string | T {
  const value = env[name];
  return value === undefined || value === '' ? fallback : value;
}

/** A positive whole number in plain decimal digits (`Number` alone would also take "1e3" or "0x10"). */
export function parsePositiveInteger(name: string, raw: string): number {
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer (got "${raw}")`);
  }
  return value;
}

/** A TCP port: 1-65535. */
export function parsePort(name: string, raw: string): number {
  const value = parsePositiveInteger(name, raw);
  if (value > 65535) throw new Error(`${name} must be a port number from 1 to 65535 (got "${raw}")`);
  return value;
}

/**
 * A positive XYM amount with at most 6 decimal places (XYM's divisibility), so a typo such as
 * "10,5" fails at startup instead of turning every POST /qsl into a 502 (TODO-035 (2)). Capped at
 * 9,000,000,000 XYM (more than the total supply), so the micro-XYM conversion stays exact.
 */
export function parseXymAmount(name: string, raw: string): number {
  if (!/^\d+(?:\.\d{1,6})?$/.test(raw) || Number(raw) <= 0 || Number(raw) > 9e9) {
    throw new Error(`${name} must be a positive XYM amount with at most 6 decimal places (got "${raw}")`);
  }
  return Number(raw);
}

/** A positive whole number of blocks, as a bigint (TODO-035 (2)). */
export function parsePositiveBlocks(name: string, raw: string): bigint {
  if (!/^\d+$/.test(raw) || BigInt(raw) < 1n) {
    throw new Error(`${name} must be a positive whole number of blocks (got "${raw}")`);
  }
  return BigInt(raw);
}

/** Exactly "true" or "false" (any case): a typo such as "0" or "no" must not silently leave a feature on. */
export function parseBoolean(name: string, raw: string): boolean {
  const normalized = raw.toLowerCase();
  if (normalized !== 'true' && normalized !== 'false') {
    throw new Error(`${name} must be "true" or "false" (got "${raw}")`);
  }
  return normalized === 'true';
}

export function assertAuthMode(value: string): 'observation' | 'required' {
  if (value !== 'observation' && value !== 'required') {
    throw new Error(`AUTH_MODE must be "observation" or "required" (got "${value}")`);
  }
  return value;
}
