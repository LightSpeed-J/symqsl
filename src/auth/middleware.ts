import type { RequestHandler } from 'express';
import { clientKey } from './clientKey.js';
import { AuthenticationError, RateLimitError } from './errors.js';
import type { NonceCache } from './nonceCache.js';
import type { FixedWindowRateLimiter } from './rateLimiter.js';
import { verifyRequestSignature } from './requestVerifier.js';

export type AuthMode = 'observation' | 'required';

/**
 * Builds the auth middleware applied to `POST /qsl`, `POST /qsl/:hash/approve` and `POST /callsigns/claims`. In
 * `observation` mode, verification failures are logged and the request proceeds unauthenticated
 * (the current rollout phase — see docs/architecture/architecture.md §7.2's 3-phase plan). In
 * `required` mode, a missing/invalid signature is rejected with 401.
 *
 * Always uses `req.originalUrl` (not `req.path`) to reconstruct the signed `@path`: `req.path` is
 * rewritten relative to the mount point inside a router (e.g. `/` instead of `/qsl`), which would
 * otherwise make every genuinely valid signature fail to verify once mounted.
 */
export function createRequireSignedRequest(opts: {
  authMode: AuthMode;
  nonceCache: NonceCache;
  rateLimiter: FixedWindowRateLimiter;
  /**
   * Per-source-IP budget, always checked as well: the keyid-keyed budget alone costs an attacker
   * nothing to escape, since a new signing key is free (security-critic, G6 review 2026-11-15, High).
   */
  ipRateLimiter: FixedWindowRateLimiter;
  replayWindowSeconds: number;
  /**
   * The authority clients address this server by (`PUBLIC_AUTHORITY`, TODO-029). `from-host` or
   * unset (observation mode only, enforced by config.ts) compares with the request's raw `Host`
   * header — never `X-Forwarded-Host`.
   */
  publicAuthority?: string;
}): RequestHandler {
  // Same rule as config.ts, for anyone building the app directly: a server that requires signatures
  // names itself (or says from-host explicitly), never silently trusting Host (TODO-029).
  if (opts.authMode === 'required' && opts.publicAuthority === undefined) {
    throw new Error('AUTH_MODE=required needs a public authority (or "from-host")');
  }
  return (req, _res, next) => {
    // Charged first, before any digest or signature work: a request only ever spends its own
    // source's budget, and junk with a bad signature is limited too (security-critic, G6 round 2).
    const source = clientKey(req);
    if (!opts.ipRateLimiter.checkAndConsume(source)) {
      next(new RateLimitError());
      return;
    }
    const result = verifyRequestSignature({
      method: req.method,
      authority:
        opts.publicAuthority === undefined || opts.publicAuthority === 'from-host'
          ? req.header('host')
          : opts.publicAuthority,
      path: req.originalUrl.split('?')[0],
      headers: {
        contentDigest: req.header('content-digest'),
        signatureInput: req.header('signature-input'),
        signature: req.header('signature'),
      },
      rawBody: req.rawBody ?? Buffer.alloc(0),
      nonceCache: opts.nonceCache,
      replayWindowSeconds: opts.replayWindowSeconds,
    });

    if (result.status === 'valid') {
      req.auth = { keyid: result.keyid };
    } else if (opts.authMode === 'required') {
      next(new AuthenticationError());
      return;
    } else if (result.status === 'invalid') {
      console.warn(`[auth:observation] invalid or unverifiable signature on ${req.method} ${req.originalUrl}`);
    }

    const rateLimitKey = req.auth?.keyid ?? source;
    if (!opts.rateLimiter.checkAndConsume(rateLimitKey)) {
      next(new RateLimitError());
      return;
    }
    next();
  };
}
