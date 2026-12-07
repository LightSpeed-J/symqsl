import { Router } from 'express';
import { clientKey, reserveKey } from '../auth/clientKey.js';
import { RateLimitError } from '../auth/errors.js';
import type { FairShareRateLimiter } from '../auth/fairShareLimiter.js';
import type { FixedWindowRateLimiter } from '../auth/rateLimiter.js';
import { normalizeAddressHex } from '../symbol/address.js';
import { getCurrencyBalance, getTransactionStatusView } from '../symbol/chainReads.js';
import { SymbolRestError } from '../symbol/restClient.js';
import { NotFoundError } from './httpErrors.js';
import { ValidationError } from './validation.js';

/**
 * The node's error, as a fixed message: these reads are cheap and unauthenticated, so the node's own
 * error text and request path are not passed on (security-critic, TODO-058).
 */
function nodeError(error: unknown, notFound: string): unknown {
  if (!(error instanceof SymbolRestError)) return error;
  return error.status === 404
    ? new NotFoundError(notFound)
    : new SymbolRestError(502, 'the Symbol node did not answer as expected', error.detail ?? error.message);
}

/**
 * Read-only chain state the CLI uses to explain what happened to what it sent (TODO-058):
 * `GET /transactions/:hash/status` and `GET /balances/:address`. Unauthenticated like the other
 * reads, and charged to the same per-source and process-wide read budgets (one node request each,
 * plus a cached currency lookup for balances), the global one only once the input is well-formed.
 */
export function createChainRouter(deps: {
  readRateLimiter: FixedWindowRateLimiter;
  readGlobalRateLimiter: FairShareRateLimiter;
  /** Overridable so tests can answer without a Symbol node. */
  getStatus?: typeof getTransactionStatusView;
  getBalance?: typeof getCurrencyBalance;
}): Router {
  const router = Router();
  const getStatus = deps.getStatus ?? getTransactionStatusView;
  const getBalance = deps.getBalance ?? getCurrencyBalance;

  router.get('/transactions/:hash/status', async (req, res, next) => {
    try {
      if (!deps.readRateLimiter.checkAndConsume(clientKey(req))) throw new RateLimitError();
      const { hash } = req.params;
      if (!/^[0-9a-fA-F]{64}$/.test(hash)) throw new ValidationError('hash must be a 64-character hex string');
      if (!deps.readGlobalRateLimiter.checkAndConsume(reserveKey(req))) throw new RateLimitError();
      res.json(await getStatus(hash));
    } catch (error) {
      next(nodeError(error, 'the node does not know this transaction (yet)'));
    }
  });

  router.get('/balances/:address', async (req, res, next) => {
    try {
      if (!deps.readRateLimiter.checkAndConsume(clientKey(req))) throw new RateLimitError();
      const { address } = req.params;
      if (normalizeAddressHex(address) === undefined) {
        throw new ValidationError('address must be a 39-character base32 or 48-character hex address');
      }
      if (!deps.readGlobalRateLimiter.checkAndConsume(reserveKey(req))) throw new RateLimitError();
      res.json(await getBalance(address));
    } catch (error) {
      next(nodeError(error, 'the node does not know this account'));
    }
  });

  return router;
}
