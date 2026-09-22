/** Per-request state the auth layer attaches; imported for its module augmentation side effect. */
export interface AuthContext {
  /** The signer's SYMBOL public key (64 lowercase hex chars), once a valid signature is verified. */
  keyid: string;
}

declare global {
  // This is the standard Express module-augmentation pattern (per @types/express's own docs);
  // there is no ES2015-module alternative for adding properties to the `Request` interface.
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** The raw request body bytes, captured by `express.json()`'s `verify` hook in app.ts —
       * needed because Content-Digest must match the bytes actually received, not a re-serialization
       * of the parsed JSON object (which could differ in whitespace/key order). */
      rawBody?: Buffer;
      /** Set once `src/auth/middleware.ts` verifies a request's signature. */
      auth?: AuthContext;
    }
  }
}

export {};
