import { createHash } from 'node:crypto';

/** RFC 9530 `Content-Digest` header value for a request body, e.g. `sha-256=:<base64>:`. */
export function computeContentDigestHeader(body: Uint8Array): string {
  return `sha-256=:${createHash('sha256').update(body).digest('base64')}:`;
}
