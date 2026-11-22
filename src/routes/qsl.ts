import type { RequestHandler } from 'express';
import { clientKey, reserveKey } from '../auth/clientKey.js';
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
import { verifyEd25519 } from '../auth/ed25519.js';
import { RateLimitError } from '../auth/errors.js';
import type { FairShareRateLimiter } from '../auth/fairShareLimiter.js';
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
  /** Caps concurrent `POST /qsl` relays per caller IP (signers are free to create, IPs are not). */
  qslCreationIpLimiter: ConcurrencyLimiter;
  /**
   * Process-wide per-minute budgets for `POST /qsl` and `POST /qsl/:hash/approve`, spent only by
   * submissions that passed every check needing no per-request node query.
   */
  qslCreationGlobalRateLimiter: FairShareRateLimiter;
  qslApprovalGlobalRateLimiter: FairShareRateLimiter;
  /** IP-keyed budget for the unauthenticated single-card reads (`GET /qsl/:hash`, `GET /qsl/:hash/pending`). */
  readRateLimiter: FixedWindowRateLimiter;
  /** Process-wide per-minute budget for the same reads, spent only by a well-formed hash. */
  readGlobalRateLimiter: FairShareRateLimiter;
  /** Overridable so tests can exercise POST /qsl validation without a Symbol node. */
  submissionContextProvider?: () => Promise<SubmissionContext>;
  /** Overridable so tests can hold a relay in flight without a Symbol node. */
  relay?: typeof relayQslCard;
  /**
   * IP-keyed budget for `GET /qsl/pending`, whose calls each fan out to many node requests. Must stay
   * well below the global one, or one source can use it all up (TODO-043).
   */
  pendingListRateLimiter: FixedWindowRateLimiter;
  /** Process-wide per-minute budget for `GET /qsl/pending`, across all callers. */
  pendingListGlobalRateLimiter: FairShareRateLimiter;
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
      const hashLockKey = input.hashLockTransactionHash.toUpperCase();
      const { signerPublicKey, hashLockConfirmed } = await validateQslSubmission(input, {
        expectedSignerPublicKey: req.auth?.keyid,
        submissionContextProvider: deps.submissionContextProvider,
        beforeNodeQueries: () => {
          // A replay of an in-flight submission is answered before it spends the budget or node reads.
          if (inFlightHashLocks.has(hashLockKey)) {
            throw new ConflictError('This QSL card submission is already being processed');
          }
          if (!deps.qslCreationGlobalRateLimiter.checkAndConsume(reserveKey(req))) throw new RateLimitError();
        },
      });

      // Checked again: another request for the same lock may have started during the node queries.
      if (inFlightHashLocks.has(hashLockKey)) {
        throw new ConflictError('This QSL card submission is already being processed');
      }
      inFlightHashLocks.add(hashLockKey);
      let outcome;
      try {
        // The per-signer slot is taken inside the per-source one; either being full means 503.
        const outer = await deps.qslCreationIpLimiter.tryRun(clientKey(req), () =>
          deps.qslCreationLimiter.tryRun(signerPublicKey, () => relay(input, { hashLockConfirmed })),
        );
        outcome = outer?.value;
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
      // A detached cosignature is an Ed25519 signature over the 32-byte parent hash: check it here,
      // so junk costs no node request and no share of the global budget.
      if (
        !verifyEd25519(
          cosignature.signerPublicKey.toLowerCase(),
          Buffer.from(cosignature.parentHash, 'hex'),
          Buffer.from(cosignature.signature, 'hex'),
        )
      ) {
        throw new ValidationError('cosignature.signature does not verify for cosignature.signerPublicKey');
      }
      if (req.auth && cosignature.signerPublicKey.toLowerCase() !== req.auth.keyid.toLowerCase()) {
        throw new ValidationError('cosignature was not signed by the authenticated request signer');
      }
      if (!deps.qslApprovalGlobalRateLimiter.checkAndConsume(reserveKey(req))) throw new RateLimitError();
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
      const callerKey = clientKey(req);
      // Per caller, and process-wide: each call costs up to ~63 node requests, so the total rate
      // must stay bounded however many source IPs callers use (security-critic, TODO-040 round 2).
      if (!deps.pendingListRateLimiter.checkAndConsume(callerKey)) throw new RateLimitError();
      // Validated before the global budget is spent, so malformed requests cannot use it up (TODO-043).
      const address = requireSymbolAddress(req.query.address);
      // Each call fans out to up to ~63 node requests, so also cap how many run at once — across all
      // callers and per caller — like POST /qsl's confirmation waits (security-critic, TODO-040). The
      // global budget is spent only once a slot is held, so a refused (503) call does not spend it.
      const outcome = await deps.pendingListLimiter.tryRun(callerKey, () => {
        if (!deps.pendingListGlobalRateLimiter.checkAndConsume(reserveKey(req))) throw new RateLimitError();
        return listPendingQslCards(address);
      });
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
      if (!deps.readRateLimiter.checkAndConsume(clientKey(req))) throw new RateLimitError();
      const hash = requireHexKey(req.params.hash, 'hash');
      if (!deps.readGlobalRateLimiter.checkAndConsume(reserveKey(req))) throw new RateLimitError();
      res.json(await getPendingQslCard(hash));
    } catch (error) {
      next(error);
    }
  });

  router.get('/:hash', async (req, res, next) => {
    try {
      if (!deps.readRateLimiter.checkAndConsume(clientKey(req))) throw new RateLimitError();
      const hash = requireHexKey(req.params.hash, 'hash');
      if (!deps.readGlobalRateLimiter.checkAndConsume(reserveKey(req))) throw new RateLimitError();
      const card = await getQslCard(hash);
      res.json(card);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
