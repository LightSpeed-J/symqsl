import { randomBytes } from 'node:crypto';
import type { KeyPair } from 'symbol-sdk/symbol';
import { computeContentDigestHeader } from '../src/http/contentDigest.js';
import { buildSignatureBase, formatSignatureInputValue, SIGNATURE_LABEL } from '../src/http/signatureBase.js';

export interface SignedRequestHeaders extends Record<string, string> {
  'Content-Digest': string;
  'Signature-Input': string;
  Signature: string;
}

/**
 * Builds the RFC 9421-subset request-signature headers documented in
 * docs/external-design/external-design.md §1.1, signed with the caller's own SYMBOL account key
 * (the same key used for QSL transaction signing — no key separation, per project-charter.md's
 * 2026-09-17 decision).
 */
export function buildSignedHeaders(input: {
  method: string;
  /** The server's authority (`new URL(serverUrl).host`): the signature is valid only for it. */
  authority: string;
  path: string;
  body: string;
  keyPair: KeyPair;
}): SignedRequestHeaders {
  const { method, authority, path, body, keyPair } = input;
  const contentDigest = computeContentDigestHeader(new TextEncoder().encode(body));
  const params = {
    created: Math.floor(Date.now() / 1000),
    nonce: randomBytes(18).toString('base64'),
    keyid: keyPair.publicKey.toString().toLowerCase(),
    alg: 'ed25519' as const,
  };
  const base = buildSignatureBase({ method, authority, path, contentDigest, params });
  const signature = keyPair.sign(new TextEncoder().encode(base));

  return {
    'Content-Digest': contentDigest,
    'Signature-Input': `${SIGNATURE_LABEL}=${formatSignatureInputValue(params)}`,
    Signature: `${SIGNATURE_LABEL}=:${Buffer.from(signature.bytes).toString('base64')}:`,
  };
}
