import { Router } from 'express';
import { approveQslCard, createQslCard, getQslCard } from '../qsl/qslService.js';
import { requireHexKey, requireQslCardData } from './validation.js';

export const qslRouter = Router();

qslRouter.post('/', async (req, res, next) => {
  try {
    const body = req.body as Record<string, unknown>;
    const result = await createQslCard({
      qslData: requireQslCardData(body.qslData),
      senderPrivateKey: requireHexKey(body.senderPrivateKey, 'senderPrivateKey'),
      recipientPublicKey: requireHexKey(body.recipientPublicKey, 'recipientPublicKey'),
    });
    res.status(202).json(result);
  } catch (error) {
    next(error);
  }
});

qslRouter.post('/:hash/approve', async (req, res, next) => {
  try {
    const hash = requireHexKey(req.params.hash, 'hash');
    const cosignerPrivateKey = requireHexKey(
      (req.body as Record<string, unknown>).cosignerPrivateKey,
      'cosignerPrivateKey',
    );
    await approveQslCard(hash, cosignerPrivateKey);
    res.status(202).json({ aggregateTransactionHash: hash, state: 'cosignature_submitted' as const });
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
