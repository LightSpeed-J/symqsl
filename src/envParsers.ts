import { normalizeAuthority } from './http/signatureBase.js';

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

/** A decimal with at most 6 decimal places, in micro-XYM; undefined for any other form. */
function decimalToMicroXym(text: string): bigint | undefined {
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(text);
  if (match === null) return undefined;
  return BigInt(match[1]) * 1_000_000n + BigInt((match[2] ?? '').padEnd(6, '0'));
}

/**
 * The same setting as {@link parseXymAmount}, exactly in micro-XYM, from its decimal digits rather than
 * float arithmetic (TODO-091). `GET /network/params` sends the amount as a JSON number, which the CLI
 * reads back through its decimal form, so a value that a double cannot carry exactly (e.g.
 * "8999999999.999999", sent as 8999999999.999998) is refused at startup: otherwise every client would
 * lock a different amount from the one this server checks for, and every card would be refused.
 */
export function parseMicroXymAmount(name: string, raw: string): bigint {
  parseXymAmount(name, raw);
  const micro = decimalToMicroXym(raw);
  if (micro === undefined || decimalToMicroXym(String(Number(raw))) !== micro) {
    throw new Error(
      `${name} cannot be sent exactly as a JSON number in GET /network/params (got "${raw}"); use fewer significant digits`,
    );
  }
  return micro;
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

/**
 * `PUBLIC_AUTHORITY` (TODO-029): a host[:port] exactly as a client's `new URL(serverUrl).host`
 * gives it after normalization — no scheme, path or whitespace; an internationalized name in
 * punycode — or `from-host`, the explicit choice to compare with each request's Host header.
 * Anything else would make every signed request fail, so it fails at startup instead. Returns the
 * normalized authority, `'from-host'`, or `undefined` when unset.
 */
export function parsePublicAuthority(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  if (raw === 'from-host') return raw;
  let host: string | undefined;
  try {
    host = /^[^\s/?#@]+$/.test(raw) ? new URL(`http://${raw}`).host : undefined;
  } catch {
    host = undefined;
  }
  if (host === undefined || normalizeAuthority(host) !== normalizeAuthority(raw)) {
    throw new Error(
      `PUBLIC_AUTHORITY must be the host[:port] clients use, without scheme or path (an internationalized name in ` +
        `punycode), or "from-host" (got "${raw}")`,
    );
  }
  return normalizeAuthority(raw);
}

/**
 * `AUTH_MODE`, `observation` when unset. Unlike the other settings, an empty value is refused rather
 * than read as unset: the Docker image sets `required` (TODO-093), and `-e AUTH_MODE=` or an env file
 * line `AUTH_MODE=${UNSET_VARIABLE}` would otherwise turn that into `observation` without anyone
 * choosing it (security-critic, TODO-093).
 */
export function authModeFromEnv(env: NodeJS.ProcessEnv): 'observation' | 'required' {
  const value = env.AUTH_MODE;
  if (value === '') {
    throw new Error('AUTH_MODE is set but empty: set it to "observation" or "required", or leave it unset');
  }
  return assertAuthMode(value ?? 'observation');
}

export function assertAuthMode(value: string): 'observation' | 'required' {
  if (value !== 'observation' && value !== 'required') {
    throw new Error(`AUTH_MODE must be "observation" or "required" (got "${value}")`);
  }
  return value;
}

/**
 * Whether listening on `host` keeps the server reachable from this machine only: `localhost`, an
 * IPv4 address in 127.0.0.0/8, or `::1` (also written out, or as `::ffff:127.x.x.x`). Anything else,
 * the wildcards `0.0.0.0` and `::` included, may be reachable from elsewhere.
 */
export function isLoopbackHost(host: string): boolean {
  const value = host.trim().toLowerCase();
  if (value === 'localhost' || value === '::1' || /^(?:0{1,4}:){7}0{0,3}1$/.test(value)) return true;
  const ipv4 = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value);
  return ipv4 !== null && ipv4[1] === '127' && ipv4.slice(2).every((part) => Number(part) <= 255);
}

/**
 * Settings that suggest machines other than this one can reach the server (TODO-088): a non-loopback
 * `HOST`, a reverse proxy in front (`TRUST_PROXY`), or a `PUBLIC_AUTHORITY` that is `from-host` or not loopback. One entry
 * per setting found, worded for a warning; empty when none is.
 */
export function exposureHints(settings: {
  host: string;
  trustProxy: unknown;
  publicAuthority: string | undefined;
}): string[] {
  const hints: string[] = [];
  if (!isLoopbackHost(settings.host)) hints.push(`HOST=${settings.host}`);
  if (settings.trustProxy !== undefined) hints.push('TRUST_PROXY is set');
  const authority = settings.publicAuthority;
  // `from-host` says outside clients are expected, whatever name they use.
  if (authority === 'from-host') hints.push('PUBLIC_AUTHORITY=from-host');
  else if (authority !== undefined) {
    const name = authority.startsWith('[') ? authority.slice(1, authority.indexOf(']')) : authority.split(':')[0];
    if (!isLoopbackHost(name)) hints.push(`PUBLIC_AUTHORITY=${authority}`);
  }
  return hints;
}
