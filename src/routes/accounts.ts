import { Router } from 'express';
import { clientKey } from '../auth/clientKey.js';
import type { AccountRegistry } from '../auth/accountRegistry.js';
import { RateLimitError } from '../auth/errors.js';
import type { FixedWindowRateLimiter } from '../auth/rateLimiter.js';
import { ConflictError, GoneError, NotFoundError } from './httpErrors.js';
import { ValidationError, requestBody, requireHexKey, requireHexSignatureField } from './validation.js';

export function createAccountsRouter(deps: {
  accountRegistry: AccountRegistry;
  rateLimiter: FixedWindowRateLimiter;
}): Router {
  const router = Router();

  router.post('/', (req, res, next) => {
    try {
      if (!deps.rateLimiter.checkAndConsume(clientKey(req))) throw new RateLimitError();
      const publicKey = requireHexKey(requestBody(req.body).publicKey, 'publicKey').toLowerCase();
      const result = deps.accountRegistry.createChallenge(publicKey);
      if (result === 'already_active') {
        throw new ConflictError('publicKey is already registered as an active account');
      }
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
      const signature = requireHexSignatureField(requestBody(req.body).signature, 'signature');
      const result = deps.accountRegistry.confirmChallenge(req.params.challengeId, signature);
      switch (result.kind) {
        case 'not_found':
          throw new NotFoundError('challenge not found or already consumed');
        case 'expired':
          throw new GoneError('challenge expired');
        case 'invalid_signature':
          throw new ValidationError('signature does not verify against the challenge nonce');
        case 'ok':
          res.status(200).json({ publicKey: result.publicKey, tier: result.tier, status: result.status });
      }
    } catch (error) {
      next(error);
    }
  });

  return router;
}
