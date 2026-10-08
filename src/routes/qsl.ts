import type { RequestHandler } from 'express';
import { Router } from 'express';
import { approveQslCard, createQslCard, getQslCard } from '../qsl/qslService.js';
import type { ApproveQslCardResult } from '../qsl/types.js';
import type { ConcurrencyLimiter } from './concurrencyLimiter.js';
import { ServiceUnavailableError } from './httpErrors.js';
import { ValidationError, requestBody, requireCosignature, requireHexKey, requirePayloadObject } from './validation.js';

/**
 * `requireSignedRequest` is applied only to the two POST routes (`POST /qsl`,
 * `POST /qsl/:hash/approve`) — `GET /qsl/:hash` stays unauthenticated in every rollout phase, per
 * docs/external-design/external-design.md §1.1 ("GET系は据え置き").
 */
export function createQslRouter(deps: {
  requireSignedRequest: RequestHandler;
  qslCreationLimiter: ConcurrencyLimiter;
}): Router {
  const router = Router();

  router.post('/', deps.requireSignedRequest, async (req, res, next) => {
    try {
      const body = requestBody(req.body);
      const input = {
        signedHashLockPayload: requirePayloadObject(body.signedHashLockPayload, 'signedHashLockPayload'),
        signedAggregatePayload: requirePayloadObject(body.signedAggregatePayload, 'signedAggregatePayload'),
        aggregateTransactionHash: requireHexKey(body.aggregateTransactionHash, 'aggregateTransactionHash'),
        hashLockTransactionHash: requireHexKey(body.hashLockTransactionHash, 'hashLockTransactionHash'),
      };
      const outcome = await deps.qslCreationLimiter.tryRun(() =>
        createQslCard(input, { expectedSignerPublicKey: req.auth?.keyid }),
      );
      if (!outcome) {
        res.setHeader('Retry-After', '30');
        throw new ServiceUnavailableError('Too many QSL card creations in progress; retry later');
      }
      res.status(202).json(outcome.value);
    } catch (error) {
      next(error);
    }
  });

  router.post('/:hash/approve', deps.requireSignedRequest, async (req, res, next) => {
    try {
      const hash = requireHexKey(req.params.hash, 'hash');
      const cosignature = requireCosignature(requestBody(req.body).cosignature);
      if (cosignature.parentHash.toLowerCase() !== hash.toLowerCase()) {
        throw new ValidationError('cosignature.parentHash must match the :hash path parameter');
      }
      await approveQslCard(cosignature);
      const result: ApproveQslCardResult = { aggregateTransactionHash: hash, state: 'cosignature_submitted' };
      res.status(202).json(result);
    } catch (error) {
      next(error);
    }
  });

  router.get('/:hash', async (req, res, next) => {
    try {
      const hash = requireHexKey(req.params.hash, 'hash');
      const card = await getQslCard(hash);
      res.json(card);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
