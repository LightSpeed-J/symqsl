import { timingSafeEqual } from 'node:crypto';
import { buildSignatureBase } from '../http/signatureBase.js';
import { computeContentDigestHeader } from '../http/contentDigest.js';
import { verifyEd25519 } from './ed25519.js';
import { isWellFormedContentDigest, parseSignatureHeader, parseSignatureInputHeader } from './headerParser.js';
import type { NonceCache } from './nonceCache.js';

export interface RawSignatureHeaders {
  contentDigest: string | undefined;
  signatureInput: string | undefined;
  signature: string | undefined;
}

export type VerificationResult =
  /** None of the three auth headers were present at all — a plain, unsigned request. */
  | { status: 'missing' }
  /** At least one header was present but the request failed verification. */
  | { status: 'invalid' }
  /** The replay cache is full (`NonceCache.admits`): refuse rather than verify and record. */
  | { status: 'busy' }
  /** This request's source already holds its share of the replay cache. */
  | { status: 'source-busy' }
  | { status: 'valid'; keyid: string };

/**
 * Verifies a request's signature per the 4-step order in
 * docs/external-design/external-design.md §1.1: (1) `created` clock-skew window, (2) Content-Digest
 * matches the actual received body, (3) Ed25519 signature over the signature base built from the
 * covered components, (4) replay via the (keyid, nonce) nonce cache.
 *
 * Ordering note: the nonce is only *recorded* as used once the signature is confirmed valid (it is
 * only *peeked* earlier, via `NonceCache.has`, to still fail fast on an actual replay before paying
 * for an Ed25519 verify). An earlier version recorded the nonce before verifying the signature,
 * matching a naive reading of the "cheap checks first" principle; a security-critic review (TODO-028
 * round 1, Medium) pointed out this let an on-path attacker who merely *observes* a victim's
 * (keyid, nonce) pair — realistic given this API has no TLS mandate today — burn that nonce with a
 * forged signature before the victim's genuine request arrives, forcing a spurious retry. Since an
 * Ed25519 verify is on the order of tens of microseconds (negligible next to the SQLite/network cost
 * most requests already involve), verifying before recording closes that vector at no meaningful
 * cost. Do not reorder this back without an explicit decision-log entry.
 */
export function verifyRequestSignature(params: {
  method: string;
  /** The authority this server answers to (`PUBLIC_AUTHORITY`, else the request's `Host`). */
  authority: string | undefined;
  path: string;
  headers: RawSignatureHeaders;
  rawBody: Buffer;
  nonceCache: NonceCache;
  /** The request's source unit (`reserveKey`), charged for the nonce it records. */
  source?: string;
  replayWindowSeconds: number;
  now?: () => number;
}): VerificationResult {
  const { method, path, headers, rawBody, nonceCache, replayWindowSeconds } = params;
  const now = params.now ?? Date.now;

  if (headers.contentDigest === undefined && headers.signatureInput === undefined && headers.signature === undefined) {
    return { status: 'missing' };
  }
  if (!isWellFormedContentDigest(headers.contentDigest)) return { status: 'invalid' };

  if (params.authority === undefined || params.authority === '') return { status: 'invalid' };
  const sigInput = parseSignatureInputHeader(headers.signatureInput);
  const sigBytes = parseSignatureHeader(headers.signature);
  if (!sigInput || !sigBytes) return { status: 'invalid' };

  // 1. `created` within the allowed clock-skew window.
  const nowSeconds = Math.floor(now() / 1000);
  if (Math.abs(nowSeconds - sigInput.created) > replayWindowSeconds) return { status: 'invalid' };

  // Peek (don't yet record) the nonce so an actual replay of a previously *accepted* request still
  // fails fast, without letting an unauthenticated caller consume it (see the function doc comment).
  if (nonceCache.has(sigInput.keyid, sigInput.nonce)) return { status: 'invalid' };
  // Before any digest or signature work: a full cache cannot record this nonce, and evicting
  // another to make room would allow a replay.
  const admission = nonceCache.admits(params.source ?? '');
  if (admission === 'full') return { status: 'busy' };
  if (admission === 'source-full') return { status: 'source-busy' };

  // 2. Content-Digest matches the actual received body bytes.
  const expectedDigest = computeContentDigestHeader(rawBody);
  const expectedBuf = Buffer.from(expectedDigest);
  const receivedBuf = Buffer.from(headers.contentDigest);
  const digestsMatch = expectedBuf.length === receivedBuf.length && timingSafeEqual(expectedBuf, receivedBuf);
  if (!digestsMatch) return { status: 'invalid' };

  // 3. Ed25519 signature verifies against the signature base built from the covered components.
  const base = buildSignatureBase({
    method,
    authority: params.authority,
    path,
    contentDigest: headers.contentDigest,
    params: sigInput,
  });
  if (!verifyEd25519(sigInput.keyid, new TextEncoder().encode(base), sigBytes)) return { status: 'invalid' };

  // 4. Only now — signature confirmed valid — record `(keyid, nonce)` as used.
  nonceCache.record(sigInput.keyid, sigInput.nonce, params.source ?? '');
  return { status: 'valid', keyid: sigInput.keyid };
}
