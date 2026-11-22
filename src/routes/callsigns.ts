import type { RequestHandler } from 'express';
import { clientKey, reserveKey } from '../auth/clientKey.js';
import { Router } from 'express';
import { RateLimitError } from '../auth/errors.js';
import type { FairShareRateLimiter } from '../auth/fairShareLimiter.js';
import type { FixedWindowRateLimiter } from '../auth/rateLimiter.js';
import {
  assertCallsignClaimShape,
  assertClaimFeeAndDeadline,
  currentClaimNetworkContext,
  currentClaimTimingContext,
  lookupCallsign,
  relayCallsignClaim,
  type ClaimSubmissionContext,
} from '../directory/directoryService.js';
import { requestBody, requirePayloadObject, ValidationError } from './validation.js';
import { CANONICAL_CALLSIGN_PATTERN } from '../directory/callsign.js';

/**
 * The callsign directory's first stage (TODO-049): `POST /callsigns/claims` relays a station's
 * self-claim (request-signed like `POST /qsl`), `GET /callsigns/:callsign` lists the self-claims for
 * a callsign. Both are unverified by nature; the CLI decides what to do with them.
 */
export function createCallsignsRouter(deps: {
  requireSignedRequest: RequestHandler;
  /** Overridable so tests can exercise validation without a Symbol node (supplies both parts). */
  claimContextProvider?: () => Promise<ClaimSubmissionContext>;
  /**
   * Process-wide per-minute budget for `POST /callsigns/claims`, consumed only by submissions that
   * pass the shape check (so junk can't spend it), before the fresh fee/time node requests.
   */
  claimGlobalRateLimiter: FairShareRateLimiter;
  /**
   * IP-keyed budget for `POST /callsigns/claims`, checked first: a valid claim costs nothing to
   * make (fresh keys need no funds), so without it one caller could keep the global budget at zero.
   */
  claimRateLimiter: FixedWindowRateLimiter;
  /** Overridable so tests can check what would be relayed without a Symbol node. */
  relay?: (payloadJson: string) => Promise<void>;
  /** Overridable so tests can answer lookups without a Symbol node. */
  lookup?: typeof lookupCallsign;
  /** IP-keyed budget for `GET /callsigns/:callsign` (each call costs up to 11 node requests). */
  lookupRateLimiter: FixedWindowRateLimiter;
  /** Process-wide per-minute budget for `GET /callsigns/:callsign`, across all callers. */
  lookupGlobalRateLimiter: FairShareRateLimiter;
}): Router {
  const router = Router();
  const networkContext = deps.claimContextProvider ?? currentClaimNetworkContext;
  const timingContext = deps.claimContextProvider ?? currentClaimTimingContext;
  const relay = deps.relay ?? relayCallsignClaim;
  const lookup = deps.lookup ?? lookupCallsign;

  router.post('/claims', deps.requireSignedRequest, async (req, res, next) => {
    try {
      if (!deps.claimRateLimiter.checkAndConsume(clientKey(req))) throw new RateLimitError();
      const payloadJson = requirePayloadObject(requestBody(req.body).signedClaimPayload, 'signedClaimPayload');
      // Shape first, against cached network values only: a malformed or foreign submission costs
      // no node request and no share of the global budget.
      const checked = assertCallsignClaimShape(payloadJson, await networkContext(), req.auth?.keyid);
      if (!deps.claimGlobalRateLimiter.checkAndConsume(reserveKey(req))) throw new RateLimitError();
      const claim = assertClaimFeeAndDeadline(checked, await timingContext());
      await relay(payloadJson);
      res.status(202).json({ ...claim, state: 'announced' });
    } catch (error) {
      next(error);
    }
  });

  // Unauthenticated, like the other GET routes: account metadata is public on the node.
  router.get('/:callsign', async (req, res, next) => {
    try {
      const callerKey = clientKey(req);
      if (!deps.lookupRateLimiter.checkAndConsume(callerKey)) throw new RateLimitError();
      const callsign = req.params.callsign;
      // Canonical form only: a callsign with "/" designators must be reduced to its base by the
      // client first (design study D3), so the server never guesses which part was meant.
      // ASCII is checked before uppercasing: toUpperCase maps some non-ASCII letters to ASCII
      // ("ß" -> "SS"), which would slip past here and fail later as a 502 instead of a 400.
      if (!/^[A-Za-z0-9]+$/.test(callsign) || !CANONICAL_CALLSIGN_PATTERN.test(callsign.toUpperCase())) {
        throw new ValidationError('callsign must be 3-16 ASCII letters and digits, with both (no "/" designators)');
      }
      // The global budget only after validation, so malformed requests can't spend it.
      if (!deps.lookupGlobalRateLimiter.checkAndConsume(reserveKey(req))) throw new RateLimitError();
      res.json(await lookup(callsign));
    } catch (error) {
      next(error);
    }
  });

  return router;
}
