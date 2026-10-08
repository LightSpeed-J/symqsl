import 'dotenv/config';

function envOr<T>(name: string, fallback: T): string | T {
  const value = process.env[name];
  return value === undefined || value === '' ? fallback : value;
}

/** For settings where a typo must fail fast rather than silently disable a safety limit (`Number('ten')` is NaN). */
function positiveIntegerEnv(name: string, fallback: number): number {
  const raw = envOr(name, String(fallback));
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer (got "${raw}")`);
  }
  return value;
}

function assertAuthMode(value: string): 'observation' | 'required' {
  if (value !== 'observation' && value !== 'required') {
    throw new Error(`AUTH_MODE must be "observation" or "required" (got "${value}")`);
  }
  return value;
}

export const config = {
  port: Number(envOr('PORT', 3000)),
  symbolNodeUrl: envOr('SYMBOL_NODE_URL', 'https://sym-test-01.opening-line.jp:3001'),
  hashLockAmountXym: Number(envOr('HASH_LOCK_AMOUNT_XYM', 10)),
  hashLockDurationBlocks: BigInt(envOr('HASH_LOCK_DURATION_BLOCKS', 5760)),
  // Server-client HTTP request signature authentication (RFC 9421 subset, TODO-028). "observation"
  // (the safe default) verifies a signature if present but only logs on failure; "required" rejects
  // POST /qsl and POST /qsl/:hash/approve requests without a valid one. See docs/architecture/
  // architecture.md §7.2 for the full 3-phase rollout plan this switches between phases 1-2 of.
  authMode: assertAuthMode(envOr('AUTH_MODE', 'observation')),
  // Acceptable clock-skew window (seconds) for a signature's `created` timestamp; also the basis
  // for how long the nonce-replay cache retains an entry.
  authReplayWindowSeconds: Number(envOr('AUTH_REPLAY_WINDOW_SECONDS', 60)),
  // SQLite file backing the account registry (`accounts` + `registration_challenges`). The parent
  // directory is created automatically on first run.
  accountRegistryDbPath: envOr('ACCOUNT_REGISTRY_DB_PATH', './data/accounts.sqlite'),
  // How long a POST /accounts registration challenge stays valid, in seconds.
  authChallengeExpirySeconds: Number(envOr('AUTH_CHALLENGE_EXPIRY_SECONDS', 300)),
  // Per-minute request budget for the (currently only) 'free' tier, keyed by signer keyid when
  // signature-verified, else by client IP. Shared across POST /qsl and POST /qsl/:hash/approve.
  rateLimitFreeTierPerMinute: Number(envOr('RATE_LIMIT_FREE_PER_MINUTE', 30)),
  // Process-wide cap on POST /qsl requests concurrently waiting for their hash lock to confirm
  // (each holds its request open and polls the Symbol node for up to 60s), and the share of it any
  // single signer may hold. Beyond either, POST /qsl answers 503 instead of queueing more waits
  // (risk R7 / TODO-015).
  maxConcurrentQslCreations: positiveIntegerEnv('MAX_CONCURRENT_QSL_CREATIONS', 10),
  maxConcurrentQslCreationsPerSigner: positiveIntegerEnv('MAX_CONCURRENT_QSL_CREATIONS_PER_SIGNER', 2),
};
