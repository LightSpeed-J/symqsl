// Parses the fixed request-signature header format symqsl's own CLI produces (see
// docs/external-design/external-design.md §1.1). This is deliberately NOT a general RFC 9421
// (Structured Field Values, RFC 8941) parser — it accepts exactly this one shape and rejects
// anything else (reordered/extra components, unexpected algorithms, malformed framing).
// Replacing it with a general library is tracked separately (todo/TODO.md TODO-025).

const SIGNATURE_INPUT_PATTERN =
  /^sig1=\("@method" "@authority" "@path" "content-digest"\);created=(\d+);nonce="([A-Za-z0-9+/=]{1,64})";keyid="([0-9a-fA-F]{64})";alg="ed25519"$/;
const SIGNATURE_PATTERN = /^sig1=:([A-Za-z0-9+/=]+):$/;
const CONTENT_DIGEST_PATTERN = /^sha-256=:([A-Za-z0-9+/=]+):$/;

export interface ParsedSignatureInput {
  created: number;
  nonce: string;
  /** Lowercased 64-character hex SYMBOL public key. */
  keyid: string;
  alg: 'ed25519';
}

/** Parses the `Signature-Input` header value; returns `null` if it doesn't match the fixed subset. */
export function parseSignatureInputHeader(value: string | undefined): ParsedSignatureInput | null {
  if (value === undefined) return null;
  const match = SIGNATURE_INPUT_PATTERN.exec(value);
  if (!match) return null;
  return { created: Number(match[1]), nonce: match[2], keyid: match[3].toLowerCase(), alg: 'ed25519' };
}

/** Parses the `Signature` header value into the raw signature bytes; `null` if malformed. */
export function parseSignatureHeader(value: string | undefined): Buffer | null {
  if (value === undefined) return null;
  const match = SIGNATURE_PATTERN.exec(value);
  return match ? Buffer.from(match[1], 'base64') : null;
}

/** Whether the `Content-Digest` header value is well-formed (`sha-256=:<base64>:`). */
export function isWellFormedContentDigest(value: string | undefined): value is string {
  return value !== undefined && CONTENT_DIGEST_PATTERN.test(value);
}
