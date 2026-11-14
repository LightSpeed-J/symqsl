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

function trustProxyEnv(): string | number | undefined {
  const raw = envOr('TRUST_PROXY', undefined);
  if (raw === undefined) return undefined;
  return /^\d+$/.test(raw) ? Number(raw) : raw;
}

/** Exactly "true" or "false" (any case): a typo such as "0" or "no" must not silently leave a feature on. */
function booleanEnv(name: string, fallback: boolean): boolean {
  const raw = envOr(name, String(fallback));
  const normalized = raw.toLowerCase();
  if (normalized !== 'true' && normalized !== 'false') {
    throw new Error(`${name} must be "true" or "false" (got "${raw}")`);
  }
  return normalized === 'true';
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
  authReplayWindowSeconds: positiveIntegerEnv('AUTH_REPLAY_WINDOW_SECONDS', 60),
  // SQLite file backing the account registry (`accounts` + `registration_challenges`). The parent
  // directory is created automatically on first run.
  accountRegistryDbPath: envOr('ACCOUNT_REGISTRY_DB_PATH', './data/accounts.sqlite'),
  // How long a POST /accounts registration challenge stays valid, in seconds.
  authChallengeExpirySeconds: positiveIntegerEnv('AUTH_CHALLENGE_EXPIRY_SECONDS', 300),
  // Per-minute request budget for the (currently only) 'free' tier, keyed by signer keyid when
  // signature-verified, else by client IP. Shared across POST /qsl and POST /qsl/:hash/approve.
  rateLimitFreeTierPerMinute: positiveIntegerEnv('RATE_LIMIT_FREE_PER_MINUTE', 30),
  // Process-wide cap on POST /qsl requests concurrently waiting for their hash lock to confirm
  // (each holds its request open and polls the Symbol node for up to 60s), and the share of it any
  // single signer may hold. Beyond either, POST /qsl answers 503 instead of queueing more waits
  // (risk R7 / TODO-015).
  maxConcurrentQslCreations: positiveIntegerEnv('MAX_CONCURRENT_QSL_CREATIONS', 10),
  maxConcurrentQslCreationsPerSigner: positiveIntegerEnv('MAX_CONCURRENT_QSL_CREATIONS_PER_SIGNER', 2),
  // Express `trust proxy` setting, for deployments behind a reverse proxy: a hop count (e.g. "1")
  // or the proxy's address/subnet. Unset (the default) trusts no proxy — correct when exposed
  // directly. See docs/technical-guide/technical-guide.md §2.3.
  trustProxy: trustProxyEnv(),
  // Process-wide per-minute budget for GET /qsl/pending across all callers (each call costs up to
  // ~63 Symbol node requests), so the node load stays bounded regardless of how many IPs call it.
  pendingListPerMinute: positiveIntegerEnv('PENDING_LIST_PER_MINUTE', 20),
  // Process-wide per-minute budget for GET /callsigns/:callsign across all callers (each call costs
  // up to 11 Symbol node requests: one metadata page plus one account lookup per returned claim).
  callsignLookupPerMinute: positiveIntegerEnv('CALLSIGN_LOOKUP_PER_MINUTE', 60),
  // Process-wide per-minute budget for POST /callsigns/claims across all callers, spent only by
  // well-formed claims (each costs two fresh node reads and an announce).
  callsignClaimsPerMinute: positiveIntegerEnv('CALLSIGN_CLAIMS_PER_MINUTE', 30),
  // Per-source-IP per-minute budget for POST /callsigns/claims, checked before the process-wide one.
  // Kept well below it: a valid claim costs nothing with a throwaway key, so a per-IP budget equal
  // to the global one would let a single source drain it. A station claims once, so a few suffice.
  callsignClaimsPerIpPerMinute: positiveIntegerEnv('CALLSIGN_CLAIMS_PER_IP_PER_MINUTE', 3),
  // Serves the read-only browser UI in web/ at "/" (TODO-031). "false" turns it off (API only).
  webUiEnabled: booleanEnv('WEB_UI_ENABLED', true),
};

// The CLI client refuses hash lock durations outside 1440-5760 blocks by default (risk R8 /
// TODO-016, `client/spendingLimits.ts`), so a value outside that range here makes every `create`
// fail client-side with an error that reads like a hostile server. Warn the operator at startup.
if (config.hashLockDurationBlocks < 1440n || config.hashLockDurationBlocks > 5760n) {
  console.warn(
    `HASH_LOCK_DURATION_BLOCKS=${config.hashLockDurationBlocks} is outside the 1440-5760 range the CLI client accepts by default; ` +
      'clients will refuse to create QSL cards unless they pass --min/--max-hash-lock-duration-blocks',
  );
}
