import type { RequestHandler } from 'express';
import { Router } from 'express';
import {
  approveQslCard,
  getPendingQslCard,
  listPendingQslCards,
  getQslCard,
  relayQslCard,
  validateQslSubmission,
  type SubmissionContext,
} from '../qsl/qslService.js';
import type { ApproveQslCardResult } from '../qsl/types.js';
import type { ConcurrencyLimiter } from './concurrencyLimiter.js';
import { RateLimitError } from '../auth/errors.js';
import type { FixedWindowRateLimiter } from '../auth/rateLimiter.js';
import { ConflictError, ServiceUnavailableError } from './httpErrors.js';
import {
  ValidationError,
  requestBody,
  requireSymbolAddress,
  requireCosignature,
  requireHexKey,
  requirePayloadObject,
} from './validation.js';

/**
 * `requireSignedRequest` is applied only to the two POST routes (`POST /qsl`,
 * `POST /qsl/:hash/approve`) — `GET /qsl/:hash` stays unauthenticated in every rollout phase, per
 * docs/external-design/external-design.md §1.1 ("GET系は据え置き").
 */
export function createQslRouter(deps: {
  requireSignedRequest: RequestHandler;
  qslCreationLimiter: ConcurrencyLimiter;
  /** Overridable so tests can exercise POST /qsl validation without a Symbol node. */
  submissionContextProvider?: () => Promise<SubmissionContext>;
  /** Overridable so tests can hold a relay in flight without a Symbol node. */
  relay?: typeof relayQslCard;
  /** IP-keyed budget for `GET /qsl/pending`, whose calls each fan out to many node requests. */
  pendingListRateLimiter: FixedWindowRateLimiter;
  /** Process-wide per-minute budget for `GET /qsl/pending`, across all callers. */
  pendingListGlobalRateLimiter: FixedWindowRateLimiter;
  /** Caps concurrent `GET /qsl/pending` calls, in total and per caller IP. */
  pendingListLimiter: ConcurrencyLimiter;
}): Router {
  const router = Router();
  // Hash lock hashes of POST /qsl requests currently being relayed. A replay of an in-flight
  // submission is answered 409 instead of taking another concurrency slot and starting a second,
  // identical confirmation wait (security-critic finding, TODO-015 round 1, High).
  const inFlightHashLocks = new Set<string>();
  const relay = deps.relay ?? relayQslCard;

  router.post('/', deps.requireSignedRequest, async (req, res, next) => {
    try {
      const body = requestBody(req.body);
      const input = {
        signedHashLockPayload: requirePayloadObject(body.signedHashLockPayload, 'signedHashLockPayload'),
        signedAggregatePayload: requirePayloadObject(body.signedAggregatePayload, 'signedAggregatePayload'),
        aggregateTransactionHash: requireHexKey(body.aggregateTransactionHash, 'aggregateTransactionHash'),
        hashLockTransactionHash: requireHexKey(body.hashLockTransactionHash, 'hashLockTransactionHash'),
      };
      const { signerPublicKey, hashLockConfirmed } = await validateQslSubmission(input, {
        expectedSignerPublicKey: req.auth?.keyid,
        submissionContextProvider: deps.submissionContextProvider,
      });

      const hashLockKey = input.hashLockTransactionHash.toUpperCase();
      if (inFlightHashLocks.has(hashLockKey)) {
        throw new ConflictError('This QSL card submission is already being processed');
      }
      inFlightHashLocks.add(hashLockKey);
      let outcome;
      try {
        outcome = await deps.qslCreationLimiter.tryRun(signerPublicKey, () => relay(input, { hashLockConfirmed }));
      } finally {
        inFlightHashLocks.delete(hashLockKey);
      }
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

  // Must be registered before `/:hash` (which would otherwise capture "pending" as a hash).
  // Unauthenticated: the node's partial pool is public, and the approver verifies each entry itself.
  router.get('/pending', async (req, res, next) => {
    try {
      const callerKey = req.ip ?? 'unknown';
      // Per caller, and process-wide: each call costs up to ~63 node requests, so the total rate
      // must stay bounded however many source IPs callers use (security-critic, TODO-040 round 2).
      if (!deps.pendingListRateLimiter.checkAndConsume(callerKey)) throw new RateLimitError();
      if (!deps.pendingListGlobalRateLimiter.checkAndConsume('global')) throw new RateLimitError();
      const address = requireSymbolAddress(req.query.address);
      // Each call fans out to up to ~63 node requests, so also cap how many run at once — across all
      // callers and per caller — like POST /qsl's confirmation waits (security-critic, TODO-040).
      const outcome = await deps.pendingListLimiter.tryRun(callerKey, () => listPendingQslCards(address));
      if (!outcome) {
        res.setHeader('Retry-After', '10');
        throw new ServiceUnavailableError('Too many pending-card listings in progress; retry later');
      }
      res.json(outcome.value);
    } catch (error) {
      next(error);
    }
  });

  // Unauthenticated like GET /qsl/:hash: a pending aggregate is already public in the node's
  // partial pool; this only reshapes it for the approving CLI's pre-cosign check (TODO-032).
  router.get('/:hash/pending', async (req, res, next) => {
    try {
      const hash = requireHexKey(req.params.hash, 'hash');
      res.json(await getPendingQslCard(hash));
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
