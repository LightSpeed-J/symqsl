import { fileURLToPath } from 'node:url';
import { clientKey, reserveKey } from './auth/clientKey.js';
import { FairShareRateLimiter } from './auth/fairShareLimiter.js';
import express, { type ErrorRequestHandler } from 'express';
import { createAccountRegistry } from './auth/accountRegistry.js';
import { RateLimitError, ReplayCacheFullError, ReplayShareExceededError } from './auth/errors.js';
import { createRequireSignedRequest, type AuthMode } from './auth/middleware.js';
import { NonceCache } from './auth/nonceCache.js';
import { FixedWindowRateLimiter } from './auth/rateLimiter.js';
import { ServiceUnavailableError } from './routes/httpErrors.js';
import './auth/requestContext.js'; // side effect: Express.Request augmentation (rawBody, auth)
import { config } from './config.js';
import { getNetworkParams, type relayQslCard, type SubmissionContext } from './qsl/qslService.js';
import type { ClaimSubmissionContext, lookupCallsign } from './directory/directoryService.js';
import type { lookupAttestations } from './directory/attestationService.js';
import { createAccountsRouter } from './routes/accounts.js';
import { createCallsignsRouter } from './routes/callsigns.js';
import { createChainRouter } from './routes/chain.js';
import { ConcurrencyLimiter } from './routes/concurrencyLimiter.js';
import { createQslRouter } from './routes/qsl.js';
import { ValidationError } from './routes/validation.js';
import { SymbolRestError } from './symbol/restClient.js';
import type { getCurrencyBalance, getTransactionStatusView } from './symbol/chainReads.js';

const WEB_UI_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

export interface CreateAppOverrides {
  authMode?: AuthMode;
  accountRegistryDbPath?: string;
  rateLimitPerMinute?: number;
  authReplayWindowSeconds?: number;
  nonceCacheMaxEntries?: number;
  authChallengeExpirySeconds?: number;
  maxConcurrentQslCreations?: number;
  maxConcurrentQslCreationsPerSigner?: number;
  maxConcurrentQslCreationsPerIp?: number;
  signedRequestsPerIpPerMinute?: number;
  qslCreationsPerMinute?: number;
  qslApprovalsPerMinute?: number;
  readsPerIpPerMinute?: number;
  readsPerMinute?: number;
  pendingListPerIpPerMinute?: number;
  /** Tests only: supplies the POST /qsl validation context instead of fetching it from the Symbol node. */
  submissionContextProvider?: () => Promise<SubmissionContext>;
  /** Tests only: replaces the Symbol-node relay step of POST /qsl. */
  relayQslCard?: typeof relayQslCard;
  trustProxy?: string | number;
  pendingListPerMinute?: number;
  callsignLookupPerMinute?: number;
  callsignClaimsPerMinute?: number;
  callsignClaimsPerIpPerMinute?: number;
  accountsPerMinute?: number;
  accountsPerIpPerMinute?: number;
  accountRegistryMaxAccounts?: number;
  /** Tests only: supplies the POST /callsigns/claims validation context instead of the Symbol node's. */
  claimContextProvider?: () => Promise<ClaimSubmissionContext>;
  /** Tests only: replaces announcing a validated callsign claim to the Symbol node. */
  relayCallsignClaim?: (payloadJson: string) => Promise<void>;
  /** Tests only: replaces the Symbol-node lookup behind GET /callsigns/:callsign. */
  lookupCallsign?: typeof lookupCallsign;
  /** Tests only: replaces announcing a validated attestation or revocation. */
  relayDirectoryTransaction?: (payloadJson: string) => Promise<void>;
  /** Tests only: replaces the Symbol-node reads behind GET /callsigns/attestations. */
  lookupAttestations?: typeof lookupAttestations;
  /** Tests only: replace the Symbol-node reads behind GET /transactions/:hash/status and GET /balances/:address. */
  getTransactionStatus?: typeof getTransactionStatusView;
  getCurrencyBalance?: typeof getCurrencyBalance;
  /** Tests only: the authority signed requests must name (see config.publicAuthority). */
  publicAuthority?: string;
  webUiEnabled?: boolean;
}

/**
 * A process-wide per-minute budget, shared fairly (TODO-062): half is first-come, the other half is
 * held for IPv4 addresses and IPv6 /48s that have made few requests this minute, so a few sources
 * can't use it all up.
 */
function serverWideBudget(limit: number): FairShareRateLimiter {
  return new FairShareRateLimiter(limit);
}

/**
 * One printable line for a request that gets a 4xx or a 503. The path tells what was asked for; for
 * an answer of the Symbol node, `detail` (its request and the start of its answer) is only ever
 * logged here (TODO-090). Both, and a message that quotes the request, are outside text.
 */
function refusalLogLine(req: express.Request, status: number, error: unknown): string {
  const printable = (text: string, max: number) => text.slice(0, max).replace(/[^\x20-\x7e]/g, '?');
  const path = req.originalUrl.split('?', 1)[0] ?? '';
  let reason = error instanceof Error ? `${error.name}: ${error.message}` : 'Unknown error';
  if (error instanceof SymbolRestError && error.detail !== undefined) reason += ` (${error.detail})`;
  return `${req.method} ${printable(path, 100)} answered ${status}: ${printable(reason, 600)}`;
}

export function createApp(overrides: CreateAppOverrides = {}) {
  const authMode = overrides.authMode ?? config.authMode;
  const replayWindowSeconds = overrides.authReplayWindowSeconds ?? config.authReplayWindowSeconds;

  // `created` is accepted while |now - created| <= W with `now` in whole seconds, i.e. for just
  // under 2W + 1 s; keep each pair a little longer than that.
  const nonceCache = new NonceCache((replayWindowSeconds * 2 + 2) * 1000, {
    maxEntries: overrides.nonceCacheMaxEntries ?? config.nonceCacheMaxEntries,
  });
  const rateLimitPerMinute = overrides.rateLimitPerMinute ?? config.rateLimitFreeTierPerMinute;
  const rateLimiter = new FixedWindowRateLimiter(rateLimitPerMinute);
  // A separate instance and setting (not the `rateLimiter` used by POST /qsl's IP-keyed fallback
  // budget): otherwise an anonymous caller's /qsl and /accounts traffic would share one counter per
  // IP (security-critic finding, TODO-028 round 1, Low), and raising the signed-request budget would
  // raise this one too.
  const accountsRateLimiter = new FixedWindowRateLimiter(
    overrides.accountsPerIpPerMinute ?? config.accountsPerIpPerMinute,
  );
  const accountRegistry = createAccountRegistry(
    overrides.accountRegistryDbPath ?? config.accountRegistryDbPath,
    overrides.authChallengeExpirySeconds ?? config.authChallengeExpirySeconds,
    { maxAccounts: overrides.accountRegistryMaxAccounts ?? config.accountRegistryMaxAccounts },
  );
  const requireSignedRequest = createRequireSignedRequest({
    authMode,
    nonceCache,
    rateLimiter,
    ipRateLimiter: new FixedWindowRateLimiter(
      overrides.signedRequestsPerIpPerMinute ?? config.signedRequestsPerIpPerMinute,
    ),
    replayWindowSeconds,
    publicAuthority: overrides.publicAuthority ?? config.publicAuthority,
  });
  // One per-IP budget for the unauthenticated single reads, each one Symbol node request.
  const readRateLimiter = new FixedWindowRateLimiter(overrides.readsPerIpPerMinute ?? config.readsPerIpPerMinute);
  const readGlobalRateLimiter = serverWideBudget(overrides.readsPerMinute ?? config.readsPerMinute);

  const app = express();
  // On every response, not just the web page's: a JSON error echoing issuer- or caller-supplied text
  // must not be sniffed into HTML either, and the strict CSP costs a JSON API nothing.
  app.use((_req, res, next) => {
    res.setHeader('Content-Security-Policy', WEB_UI_CSP);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });
  // Behind a reverse proxy every request otherwise appears to come from the proxy, so all callers
  // would share one IP-keyed rate-limit/concurrency budget. Only set this to the proxy hop count (or
  // its address) the deployment actually has: trusting more lets callers spoof X-Forwarded-For.
  const trustProxy = overrides.trustProxy ?? config.trustProxy;
  if (trustProxy !== undefined) app.set('trust proxy', trustProxy);
  // Signed transaction payloads (POST /qsl, POST /qsl/:hash/approve) top out at a few KB — a Symbol
  // transfer message caps at 1023 bytes, hex-encoded to ~2KB, plus aggregate/hash-lock overhead.
  // Explicitly capping well below express.json()'s 100kb default shrinks the blast radius of the
  // unauthenticated-relay resource-exhaustion risk tracked as R7/TODO-015.
  app.use(
    express.json({
      limit: '20kb',
      // No legitimate client compresses its request body (client/apiClient.ts never sets
      // Content-Encoding), so refuse it (415) rather than expose decompression to anyone: it was
      // the surface of GHSA-27r3-jxmh-p828, and it would make Content-Digest cover the inflated
      // bytes instead of what was actually received (security-critic finding, 2026-10-25).
      inflate: false,
      // Captures the raw body bytes before JSON parsing discards them: Content-Digest verification
      // must compare against what was actually received, not a re-serialization of the parsed
      // object (which could differ in whitespace/key order and thus never match).
      verify: (req, _res, buf) => {
        (req as express.Request).rawBody = Buffer.from(buf);
      },
    }),
  );

  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  app.get('/network/params', async (req, res, next) => {
    try {
      if (!readRateLimiter.checkAndConsume(clientKey(req))) throw new RateLimitError();
      if (!readGlobalRateLimiter.checkAndConsume(reserveKey(req))) throw new RateLimitError();
      res.json(await getNetworkParams());
    } catch (error) {
      next(error);
    }
  });
  const qslCreationLimiter = new ConcurrencyLimiter(
    overrides.maxConcurrentQslCreations ?? config.maxConcurrentQslCreations,
    overrides.maxConcurrentQslCreationsPerSigner ?? config.maxConcurrentQslCreationsPerSigner,
  );
  app.use(
    '/qsl',
    createQslRouter({
      requireSignedRequest,
      qslCreationLimiter,
      qslCreationIpLimiter: new ConcurrencyLimiter(
        overrides.maxConcurrentQslCreations ?? config.maxConcurrentQslCreations,
        overrides.maxConcurrentQslCreationsPerIp ?? config.maxConcurrentQslCreationsPerIp,
      ),
      qslCreationGlobalRateLimiter: serverWideBudget(overrides.qslCreationsPerMinute ?? config.qslCreationsPerMinute),
      qslApprovalGlobalRateLimiter: serverWideBudget(overrides.qslApprovalsPerMinute ?? config.qslApprovalsPerMinute),
      readRateLimiter,
      readGlobalRateLimiter,
      submissionContextProvider: overrides.submissionContextProvider,
      relay: overrides.relayQslCard,
      // Its own budget, like `/accounts`: one call fans out to many node requests (TODO-040).
      pendingListRateLimiter: new FixedWindowRateLimiter(
        overrides.pendingListPerIpPerMinute ?? config.pendingListPerIpPerMinute,
      ),
      pendingListGlobalRateLimiter: serverWideBudget(overrides.pendingListPerMinute ?? config.pendingListPerMinute),
      pendingListLimiter: new ConcurrencyLimiter(4, 1),
    }),
  );
  app.use(
    createChainRouter({
      readRateLimiter,
      readGlobalRateLimiter,
      getStatus: overrides.getTransactionStatus,
      getBalance: overrides.getCurrencyBalance,
    }),
  );
  app.use(
    '/accounts',
    createAccountsRouter({
      accountRegistry,
      rateLimiter: accountsRateLimiter,
      globalRateLimiter: serverWideBudget(overrides.accountsPerMinute ?? config.accountsPerMinute),
    }),
  );
  app.use(
    '/callsigns',
    createCallsignsRouter({
      requireSignedRequest,
      claimContextProvider: overrides.claimContextProvider,
      relay: overrides.relayCallsignClaim,
      lookup: overrides.lookupCallsign,
      relayDirectoryTransaction: overrides.relayDirectoryTransaction,
      lookupAttestations: overrides.lookupAttestations,
      claimRateLimiter: new FixedWindowRateLimiter(
        overrides.callsignClaimsPerIpPerMinute ?? config.callsignClaimsPerIpPerMinute,
      ),
      claimGlobalRateLimiter: serverWideBudget(overrides.callsignClaimsPerMinute ?? config.callsignClaimsPerMinute),
      // Its own budgets, like GET /qsl/pending's: each lookup fans out to several node requests.
      lookupRateLimiter: new FixedWindowRateLimiter(rateLimitPerMinute),
      lookupGlobalRateLimiter: serverWideBudget(overrides.callsignLookupPerMinute ?? config.callsignLookupPerMinute),
    }),
  );

  // Read-only browser UI (TODO-031): static files from <repo>/web, resolved relative to this module
  // so it works from both src/ (tsx) and dist/ (built). Mounted after the API routers so no file can
  // ever shadow an API path. It never handles keys; everything it shows is issuer-controlled, hence
  // the strict CSP above, which only allows this origin's own script and styles.
  if (overrides.webUiEnabled ?? config.webUiEnabled) {
    app.use(express.static(fileURLToPath(new URL('../web', import.meta.url))));
  }

  const handleError: ErrorRequestHandler = (error, req, res, _next) => {
    let status = 502;
    const errorStatus = (error as { status?: unknown }).status;
    if (error instanceof SymbolRestError) status = error.status;
    else if (error instanceof ValidationError) status = 400;
    // express.json() throws a SyntaxError with `status: 400` for malformed request bodies; symqsl's
    // own error classes (httpErrors.ts, auth/errors.ts, qslService.ts) carry 4xx statuses, plus
    // ServiceUnavailableError's 503 for the POST /qsl concurrency cap. (Directory errors, e.g.
    // InvalidCallsignClaimError, carry 400 the same way.)
    else if (typeof errorStatus === 'number' && ((errorStatus >= 400 && errorStatus < 500) || errorStatus === 503)) {
      status = errorStatus;
    }
    // Replay-cache refusals are expected under attack; the auth middleware logs them at most once a
    // minute instead. Other refused requests (4xx, and 503 when busy) get one line: anyone can cause them at will, and a
    // stack trace each would flood the log (TODO-073 (4)).
    if (!(error instanceof ReplayCacheFullError || error instanceof ReplayShareExceededError)) {
      if (status < 500 || error instanceof ServiceUnavailableError) console.warn(refusalLogLine(req, status, error));
      else console.error(error);
    }
    res.status(status).json({ error: error instanceof Error ? error.message : 'Unknown error' });
  };
  app.use(handleError);

  return app;
}
