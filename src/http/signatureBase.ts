export const SIGNATURE_LABEL = 'sig1';

/** The fixed set of components symqsl's own CLI covers, in this exact order. This is a limited
 * subset of RFC 9421 (see docs/external-design/external-design.md §1.1) — not a general
 * implementation — so both the client (signing) and server (verifying) build the signature base
 * from exactly these four components and nothing else. `@authority` ties a signed request to the
 * server it was meant for, so it can't be replayed to another symqsl deployment (TODO-029). */
export const COVERED_COMPONENTS = ['@method', '@authority', '@path', 'content-digest'] as const;

/**
 * The `@authority` of a request as both sides compare it (RFC 9421 §2.2.3): the host and port,
 * lowercased, without a default port (80/443) — what `new URL(serverUrl).host` gives the client and
 * what a client sends as `Host`.
 */
export function normalizeAuthority(authority: string): string {
  return authority
    .trim()
    .toLowerCase()
    .replace(/:(?:80|443)$/, '');
}

export interface SignatureParams {
  /** Signing time, UNIX seconds. */
  created: number;
  /** Replay-prevention nonce, opaque string (base64 alphabet). */
  nonce: string;
  /** Signer's SYMBOL public key, 64 lowercase hex characters. */
  keyid: string;
  alg: 'ed25519';
}

/** The value that follows `sig1=` in the `Signature-Input` header — also embedded verbatim as the
 * final `@signature-params` line of the signature base itself (see `buildSignatureBase`). */
export function formatSignatureInputValue(params: SignatureParams): string {
  const componentList = COVERED_COMPONENTS.map((component) => `"${component}"`).join(' ');
  return `(${componentList});created=${params.created};nonce="${params.nonce}";keyid="${params.keyid}";alg="${params.alg}"`;
}

/**
 * Builds the exact byte sequence that gets Ed25519-signed (client) / verified (server) for a
 * request. The client and server MUST call this with identical inputs to agree byte-for-byte on
 * the result — this function is the single source of truth for that agreement; the signing and
 * verification algorithm itself must never be reimplemented anywhere else.
 */
export function buildSignatureBase(input: {
  /** HTTP method, e.g. "POST". Compared case-insensitively is not assumed — always pass it
   * already uppercase (`req.method` on the server is already uppercase). */
  method: string;
  /** The server's authority (host[:port]); normalized here with {@link normalizeAuthority}. */
  authority: string;
  /** Request path only — no scheme, host, or query string (e.g. "/qsl", "/qsl/<hash>/approve"). */
  path: string;
  /** The literal value of the received `Content-Digest` header (not recomputed here — comparing
   * it against the actual body digest is a separate, earlier verification step). */
  contentDigest: string;
  params: SignatureParams;
}): string {
  const { method, path, contentDigest, params } = input;
  return [
    `"@method": ${method}`,
    `"@authority": ${normalizeAuthority(input.authority)}`,
    `"@path": ${path}`,
    `"content-digest": ${contentDigest}`,
    `"@signature-params": ${formatSignatureInputValue(params)}`,
  ].join('\n');
}

/** Prefix of what `register` signs to prove key possession (`POST /accounts/:challengeId/confirm`). */
export const REGISTRATION_CHALLENGE_PREFIX = 'symqsl-account-registration-v1:';

/**
 * The exact text `register` signs (client) and `confirmChallenge` verifies (server):
 * `symqsl-account-registration-v1:<challengeId>:<nonce>`. The challenge comes from a server the
 * client does not trust, so the client must never sign server-chosen bytes as they are: a SYMBOL
 * cosignature is an Ed25519 signature over a raw 32-byte transaction hash, and a hostile server
 * could send such a hash as the "nonce" and get a cosignature that moves the user's funds
 * (security-critic, G6 review 2026-11-15, Critical). The fixed ASCII prefix and the strict formats
 * (32 and 64 lowercase hex characters) make the signed message at least 128 bytes of ASCII, which
 * can never be a 32-byte transaction hash. Throws if either value is malformed.
 */
export function registrationChallengeMessage(challenge: { challengeId: string; nonce: string }): string {
  if (!/^[0-9a-f]{32}$/.test(challenge.challengeId)) {
    throw new Error('registration challenge: challengeId must be 32 lowercase hex characters');
  }
  if (!/^[0-9a-f]{64}$/.test(challenge.nonce)) {
    throw new Error('registration challenge: nonce must be 64 lowercase hex characters');
  }
  return `${REGISTRATION_CHALLENGE_PREFIX}${challenge.challengeId}:${challenge.nonce}`;
}
