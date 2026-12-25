import dotenv from 'dotenv';
import {
  authModeFromEnv,
  envValueOr,
  exposureHints,
  parseBoolean,
  parsePositiveBlocks,
  parsePort,
  parseMicroXymAmount,
  parsePositiveInteger,
  parsePublicAuthority,
  parseXymAmount,
} from './envParsers.js';

// Tests must not depend on a developer's local .env (e.g. AUTH_MODE=required turned 11 route tests
// into 401s, TODO-056): under vitest only the real environment and the defaults below apply.
// The options are explicit because dotenv 18 also takes them from DOTENV_* variables: `.env` in the
// working directory, never winning over the real environment (the Docker image's AUTH_MODE=required).
if (process.env.VITEST === undefined) dotenv.config({ path: '.env', override: false, encoding: 'utf8', fast: false });

const envOr = <T>(name: string, fallback: T): string | T => envValueOr(process.env, name, fallback);
const positiveIntegerEnv = (name: string, fallback: number) =>
  parsePositiveInteger(name, envOr(name, String(fallback)));
const xymAmountEnv = (name: string, fallback: string) => parseXymAmount(name, envOr(name, fallback));
const positiveBlocksEnv = (name: string, fallback: string) => parsePositiveBlocks(name, envOr(name, fallback));
const booleanEnv = (name: string, fallback: boolean) => parseBoolean(name, envOr(name, String(fallback)));

function trustProxyEnv(): string | number | undefined {
  const raw = envOr('TRUST_PROXY', undefined);
  if (raw === undefined) return undefined;
  return /^\d+$/.test(raw) ? Number(raw) : raw;
}

export const config = {
  port: parsePort('PORT', envOr('PORT', '3000')),
  // Listening address. Defaults to this machine only (TODO-061): a station running a local server
  // just to approve a card should not offer it to its whole network. The Docker image sets 0.0.0.0.
  host: envOr('HOST', '127.0.0.1'),
  // The authority (host[:port]) clients use to reach this server, which signed requests must name
  // (TODO-029). Unset, the request's Host header is used; set it behind a proxy that rewrites Host.
  publicAuthority: parsePublicAuthority(envOr('PUBLIC_AUTHORITY', undefined)),
  symbolNodeUrl: envOr('SYMBOL_NODE_URL', 'https://sym-test-01.opening-line.jp:3001'),
  // As advertised in GET /network/params (a JSON number), and exactly, for checking a submission's lock
  // (TODO-091; the startup check makes the two agree).
  hashLockAmountXym: xymAmountEnv('HASH_LOCK_AMOUNT_XYM', '10'),
  hashLockAmountMicroXym: parseMicroXymAmount('HASH_LOCK_AMOUNT_XYM', envOr('HASH_LOCK_AMOUNT_XYM', '10')),
  hashLockDurationBlocks: positiveBlocksEnv('HASH_LOCK_DURATION_BLOCKS', '5760'),
  // Server-client HTTP request signature authentication (RFC 9421 subset, TODO-028). "observation"
  // (the safe default) verifies a signature if present but only logs on failure; "required" rejects
  // requests to the five signed routes (POST /qsl, POST /qsl/:hash/approve, POST /callsigns/claims,
  // POST /callsigns/attestations, POST /callsigns/revocations) without a valid one. See
  // docs/architecture/architecture.md §7.2 for the full 3-phase rollout plan this switches between
  // phases 1-2 of.
  authMode: authModeFromEnv(process.env),
  // Acceptable clock-skew window (seconds) for a signature's `created` timestamp; also the basis
  // for how long the nonce-replay cache retains an entry.
  authReplayWindowSeconds: positiveIntegerEnv('AUTH_REPLAY_WINDOW_SECONDS', 60),
  // Most (keyid, nonce) pairs the replay cache keeps; one source unit may hold 1% of it. Past
  // either, new signed requests are refused (429 for the source, 503 when the whole cache is full)
  // rather than forgetting a pair early (which would allow a replay).
  nonceCacheMaxEntries: positiveIntegerEnv('NONCE_CACHE_MAX_ENTRIES', 100_000),
  // SQLite file backing the account registry (`accounts` + `registration_challenges`). The parent
  // directory is created automatically on first run.
  accountRegistryDbPath: envOr('ACCOUNT_REGISTRY_DB_PATH', './data/accounts.sqlite'),
  // How long a POST /accounts registration challenge stays valid, in seconds.
  authChallengeExpirySeconds: positiveIntegerEnv('AUTH_CHALLENGE_EXPIRY_SECONDS', 300),
  // Per-minute request budget for the (currently only) 'free' tier, keyed by signer keyid when
  // signature-verified, else by client address (IPv4, or IPv6 /64; src/auth/clientKey.ts). Shared by
  // the five signed routes (see authMode). Not used by /accounts (ACCOUNTS_PER_IP_PER_MINUTE).
  rateLimitFreeTierPerMinute: positiveIntegerEnv('RATE_LIMIT_FREE_PER_MINUTE', 30),
  // Process-wide cap on POST /qsl requests concurrently waiting for their hash lock to confirm
  // (each holds its request open and polls the Symbol node for up to 60s), and the share of it any
  // single signer may hold. Beyond either, POST /qsl answers 503 instead of queueing more waits
  // (risk R7 / TODO-015).
  maxConcurrentQslCreations: positiveIntegerEnv('MAX_CONCURRENT_QSL_CREATIONS', 10),
  maxConcurrentQslCreationsPerSigner: positiveIntegerEnv('MAX_CONCURRENT_QSL_CREATIONS_PER_SIGNER', 2),
  // ... and per client address (IPv4, or IPv6 /64): a new signing key is free, an address is not (security-critic, G6 review).
  maxConcurrentQslCreationsPerIp: positiveIntegerEnv('MAX_CONCURRENT_QSL_CREATIONS_PER_IP', 2),
  // Per-source-IP per-minute budget for every signed request (the five signed routes, see
  // authMode), checked in addition to the per-signer RATE_LIMIT_FREE_PER_MINUTE: a
  // new signing key costs nothing, so the per-signer budget alone does not bound one source.
  signedRequestsPerIpPerMinute: positiveIntegerEnv('SIGNED_REQUESTS_PER_IP_PER_MINUTE', 10),
  // Process-wide per-minute budgets for POST /qsl and POST /qsl/:hash/approve, spent only by
  // submissions that passed every check needing no per-request node query (each POST /qsl then
  // costs three fresh node reads and a relay; each approval an announce).
  qslCreationsPerMinute: positiveIntegerEnv('QSL_CREATIONS_PER_MINUTE', 30),
  qslApprovalsPerMinute: positiveIntegerEnv('QSL_APPROVALS_PER_MINUTE', 60),
  // Per-source-IP per-minute budget for the unauthenticated single reads (GET /network/params,
  // GET /qsl/:hash, GET /qsl/:hash/pending, GET /transactions/:hash/status, GET /balances/:address),
  // each one or two Symbol node requests (TODO-035 (4), TODO-058).
  readsPerIpPerMinute: positiveIntegerEnv('READS_PER_IP_PER_MINUTE', 60),
  // Process-wide per-minute budget for the same reads, so the load they put on the Symbol node stays
  // bounded however many source addresses callers use (security-critic, G6 review round 2).
  readsPerMinute: positiveIntegerEnv('READS_PER_MINUTE', 600),
  // Express `trust proxy` setting, for deployments behind a reverse proxy: a hop count (e.g. "1")
  // or the proxy's address/subnet. Unset (the default) trusts no proxy — correct when exposed
  // directly. See docs/technical-guide/technical-guide.md §2.3.
  trustProxy: trustProxyEnv(),
  // Process-wide per-minute budget for GET /qsl/pending across all callers (each call costs up to
  // ~63 Symbol node requests), so the node load stays bounded regardless of how many IPs call it.
  pendingListPerMinute: positiveIntegerEnv('PENDING_LIST_PER_MINUTE', 20),
  // Per-source-IP per-minute budget for GET /qsl/pending. Kept well below PENDING_LIST_PER_MINUTE,
  // or one source could use up the server-wide budget (TODO-043).
  pendingListPerIpPerMinute: positiveIntegerEnv('PENDING_LIST_PER_IP_PER_MINUTE', 5),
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
  // Per-source-IP per-minute budget shared by POST /accounts and POST /accounts/:challengeId/confirm,
  // checked first. Registering takes two requests, once; kept well below ACCOUNTS_PER_MINUTE.
  accountsPerIpPerMinute: positiveIntegerEnv('ACCOUNTS_PER_IP_PER_MINUTE', 5),
  // Process-wide per-minute budget shared by the same two routes, spent only by well-formed requests.
  // Each POST /accounts writes a row kept until its expiry, so without it many sources within their
  // per-IP budget could grow the registry without limit.
  accountsPerMinute: positiveIntegerEnv('ACCOUNTS_PER_MINUTE', 30),
  // Most accounts the registry keeps (nothing deletes one but the operator); past it, registration
  // answers 503.
  accountRegistryMaxAccounts: positiveIntegerEnv('ACCOUNT_REGISTRY_MAX_ACCOUNTS', 100_000),
  // Serves the read-only browser UI in web/ at "/" (TODO-031). "false" turns it off (API only).
  webUiEnabled: booleanEnv('WEB_UI_ENABLED', true),
};

// A server-wide budget of 3 or less leaves a reserve of 1 or 0 (src/auth/fairShareLimiter.ts),
// so it is nearly first-come again and a single source can use it up (TODO-062).
for (const [name, value] of [
  ['READS_PER_MINUTE', config.readsPerMinute],
  ['QSL_CREATIONS_PER_MINUTE', config.qslCreationsPerMinute],
  ['QSL_APPROVALS_PER_MINUTE', config.qslApprovalsPerMinute],
  ['PENDING_LIST_PER_MINUTE', config.pendingListPerMinute],
  ['CALLSIGN_LOOKUP_PER_MINUTE', config.callsignLookupPerMinute],
  ['CALLSIGN_CLAIMS_PER_MINUTE', config.callsignClaimsPerMinute],
  ['ACCOUNTS_PER_MINUTE', config.accountsPerMinute],
] as const) {
  if (value <= 3) {
    console.warn(`${name}=${value} leaves almost no reserve for light users; a single source can use it all up`);
  }
}

// One source must not be able to take most of the server-wide /accounts budget by itself.
if (config.accountsPerIpPerMinute * 4 > config.accountsPerMinute) {
  console.warn(
    `ACCOUNTS_PER_IP_PER_MINUTE=${config.accountsPerIpPerMinute} is over a quarter of ACCOUNTS_PER_MINUTE=${config.accountsPerMinute}; a few sources can use up registration for everyone`,
  );
}

// Without PUBLIC_AUTHORITY the server would compare a signature's @authority with the request's
// Host, which whoever relays a captured request chooses: the cross-deployment protection (TODO-029)
// would only stop accidental reuse. A server that requires signatures must name itself, or opt out
// explicitly with PUBLIC_AUTHORITY=from-host (security-critic, TODO-029).
if (config.authMode === 'required' && config.publicAuthority === undefined) {
  throw new Error(
    'AUTH_MODE=required needs PUBLIC_AUTHORITY: the host[:port] clients use to reach this server (or "from-host" to ' +
      "check against each request's Host header, which a relaying party can set)",
  );
}

// In observation mode, requests that are unsigned (silently), badly signed or replayed (with a log
// line) go through, which is fine on this machine but not where others can reach the server: the
// Docker image listens on 0.0.0.0, and a reverse proxy in front shows in TRUST_PROXY or
// PUBLIC_AUTHORITY (TODO-088). Warn rather than refuse, so the server can still be tried out.
const exposure = config.authMode === 'observation' ? exposureHints(config) : [];
if (exposure.length > 0) {
  console.warn(
    `AUTH_MODE=observation, and ${exposure.join(', ')} suggests other machines may reach this server: unsigned ` +
      'requests are let through silently, badly signed or replayed ones with only a log line, and their rate limit ' +
      'falls back to the source address. Harmless if only this machine can reach the port (e.g. Docker -p 127.0.0.1:3000:3000); ' +
      'otherwise set AUTH_MODE=required with PUBLIC_AUTHORITY.',
  );
}

// The CLI client refuses hash lock durations outside 1440-5760 blocks by default (risk R8 /
// TODO-016, `client/spendingLimits.ts`), so a value outside that range here makes every `create`
// fail client-side with an error that reads like a hostile server. Warn the operator at startup.
if (config.hashLockDurationBlocks < 1440n || config.hashLockDurationBlocks > 5760n) {
  console.warn(
    `HASH_LOCK_DURATION_BLOCKS=${config.hashLockDurationBlocks} is outside the 1440-5760 range the CLI client accepts by default; ` +
      'clients will refuse to create QSL cards unless they pass --min/--max-hash-lock-duration-blocks',
  );
}
