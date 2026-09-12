import { Router } from 'express';
import { approveQslCard, createQslCard, getQslCard } from '../qsl/qslService.js';
import type { QslCardData } from '../qsl/types.js';

export const qslRouter = Router();

interface CreateQslCardBody {
  qslData: QslCardData;
  senderPrivateKey: string;
  recipientPublicKey: string;
}

qslRouter.post('/', async (req, res, next) => {
  try {
    const body = req.body as CreateQslCardBody;
    const result = await createQslCard(body);
    res.status(202).json(result);
  } catch (error) {
    next(error);
  }
});

interface ApproveQslCardBody {
  cosignerPrivateKey: string;
}

qslRouter.post('/:hash/approve', async (req, res, next) => {
  try {
    const { cosignerPrivateKey } = req.body as ApproveQslCardBody;
    await approveQslCard(req.params.hash, cosignerPrivateKey);
    res.status(202).json({ aggregateTransactionHash: req.params.hash, state: 'cosignature_submitted' });
  } catch (error) {
    next(error);
  }
});

qslRouter.get('/:hash', async (req, res, next) => {
  try {
    const card = await getQslCard(req.params.hash);
    res.json(card);
  } catch (error) {
    next(error);
  }
});
