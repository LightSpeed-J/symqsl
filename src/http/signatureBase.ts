export const SIGNATURE_LABEL = 'sig1';

/** The fixed set of components symqsl's own CLI covers, in this exact order. This is a limited
 * subset of RFC 9421 (see docs/external-design/external-design.md §1.1) — not a general
 * implementation — so both the client (signing) and server (verifying) build the signature base
 * from exactly these three components and nothing else. */
export const COVERED_COMPONENTS = ['@method', '@path', 'content-digest'] as const;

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
    `"@path": ${path}`,
    `"content-digest": ${contentDigest}`,
    `"@signature-params": ${formatSignatureInputValue(params)}`,
  ].join('\n');
}
