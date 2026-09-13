import { Router } from 'express';
import { approveQslCard, createQslCard, getQslCard } from '../qsl/qslService.js';
import type { ApproveQslCardResult } from '../qsl/types.js';
import { ValidationError, requestBody, requireCosignature, requireHexKey, requirePayloadObject } from './validation.js';

export const qslRouter = Router();

qslRouter.post('/', async (req, res, next) => {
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

qslRouter.post('/:hash/approve', async (req, res, next) => {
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

qslRouter.get('/:hash', async (req, res, next) => {
  try {
    const hash = requireHexKey(req.params.hash, 'hash');
    const card = await getQslCard(hash);
    res.json(card);
  } catch (error) {
    next(error);
  }
});
