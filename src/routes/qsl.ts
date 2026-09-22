import type { RequestHandler } from 'express';
import { Router } from 'express';
import { approveQslCard, createQslCard, getQslCard } from '../qsl/qslService.js';
import type { ApproveQslCardResult } from '../qsl/types.js';
import { ValidationError, requestBody, requireCosignature, requireHexKey, requirePayloadObject } from './validation.js';

/**
 * `requireSignedRequest` is applied only to the two POST routes (`POST /qsl`,
 * `POST /qsl/:hash/approve`) — `GET /qsl/:hash` stays unauthenticated in every rollout phase, per
 * docs/external-design/external-design.md §1.1 ("GET系は据え置き").
 */
export function createQslRouter(deps: { requireSignedRequest: RequestHandler }): Router {
  const router = Router();

  router.post('/', deps.requireSignedRequest, async (req, res, next) => {
    try {
      const body = requestBody(req.body);
      const result = await createQslCard({
        signedHashLockPayload: requirePayloadObject(body.signedHashLockPayload, 'signedHashLockPayload'),
        signedAggregatePayload: requirePayloadObject(body.signedAggregatePayload, 'signedAggregatePayload'),
        aggregateTransactionHash: requireHexKey(body.aggregateTransactionHash, 'aggregateTransactionHash'),
        hashLockTransactionHash: requireHexKey(body.hashLockTransactionHash, 'hashLockTransactionHash'),
      });
      res.status(202).json(result);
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
