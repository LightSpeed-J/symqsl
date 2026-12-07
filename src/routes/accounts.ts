import { Router } from 'express';
import { clientKey, reserveKey } from '../auth/clientKey.js';
import type { AccountRegistry } from '../auth/accountRegistry.js';
import { RateLimitError } from '../auth/errors.js';
import type { FairShareRateLimiter } from '../auth/fairShareLimiter.js';
import type { FixedWindowRateLimiter } from '../auth/rateLimiter.js';
import { ConflictError, GoneError, NotFoundError, ServiceUnavailableError } from './httpErrors.js';
import { ValidationError, requestBody, requireHexKey, requireHexSignatureField } from './validation.js';

export function createAccountsRouter(deps: {
  accountRegistry: AccountRegistry;
  rateLimiter: FixedWindowRateLimiter;
  /** Server-wide budget shared by both routes (ACCOUNTS_PER_MINUTE), spent after validation. */
  globalRateLimiter: FairShareRateLimiter;
}): Router {
  const router = Router();

  router.post('/', (req, res, next) => {
    try {
      if (!deps.rateLimiter.checkAndConsume(clientKey(req))) throw new RateLimitError();
      const publicKey = requireHexKey(requestBody(req.body).publicKey, 'publicKey').toLowerCase();
      // Many /64s each within their own budget could otherwise write rows without limit.
      if (!deps.globalRateLimiter.checkAndConsume(reserveKey(req))) throw new RateLimitError();
      const result = deps.accountRegistry.createChallenge(publicKey);
      if (result === 'already_active') {
        throw new ConflictError('publicKey is already registered as an active account');
      }
      if (result === 'full') throw new ServiceUnavailableError('the account registry is full');
      res.status(201).json(result);
    } catch (error) {
      next(error);
    }
  });

  router.post('/:challengeId/confirm', (req, res, next) => {
    try {
      // Same guard as POST / above: this endpoint does real work (SQLite lookup, hex-format check,
      // an Ed25519 verify, and on the already-consumed path a second lookup) for every request, and
      // is reachable by construction without any established identity — omitting a rate limit here
      // reopened the unauthenticated-resource-exhaustion risk (R7/TODO-015) on a brand-new endpoint
      // (security-critic finding, TODO-028 round 1, High).
      if (!deps.rateLimiter.checkAndConsume(clientKey(req))) throw new RateLimitError();
      // The only IDs createChallenge issues; anything else is refused before it costs any budget.
      if (!/^[0-9a-f]{32}$/.test(req.params.challengeId))
        throw new ValidationError('challengeId must be 32 lowercase hex characters');
      const signature = requireHexSignatureField(requestBody(req.body).signature, 'signature');
      if (!deps.globalRateLimiter.checkAndConsume(reserveKey(req))) throw new RateLimitError();
      const result = deps.accountRegistry.confirmChallenge(req.params.challengeId, signature);
      switch (result.kind) {
        case 'not_found':
          throw new NotFoundError('challenge not found or already consumed');
        case 'expired':
          throw new GoneError('challenge expired');
        case 'invalid_signature':
          throw new ValidationError('signature does not verify against the challenge nonce');
        case 'full':
          throw new ServiceUnavailableError('the account registry is full');
        case 'ok':
          res.status(200).json({ publicKey: result.publicKey, tier: result.tier, status: result.status });
      }
    } catch (error) {
      next(error);
    }
  });

  return router;
}
