// Signature checks for everything the CLI verifies (TODO-080). The CLI uses symbol-sdk's JavaScript
// Ed25519 (ed25519Backend.ts), whose verify, unlike symbol-sdk's WebAssembly build and the Symbol
// node, does not refuse a small-order or mixed-order public key or S = 0: with the identity point as
// the "public key", R = identity and S = 0 verify for any message, a signature nobody made. These
// checks add exactly those refusals, so a hostile server cannot present such a "signature" as the
// issuer's, attestor's or station's (risk R9). Only public data is handled here, so the arithmetic
// below need not be constant-time.
import './ed25519Backend.js';
import { PublicKey, Signature } from 'symbol-sdk';
import { Verifier, type SymbolFacade, type models } from 'symbol-sdk/symbol';

const P = 2n ** 255n - 19n;
const L = 2n ** 252n + 27742317777372353535851937790883648493n; // order of the base point's group
const mod = (value: bigint): bigint => ((value % P) + P) % P;
const power = (base: bigint, exponent: bigint): bigint => {
  let result = 1n;
  let square = mod(base);
  for (let e = exponent; e > 0n; e >>= 1n) {
    if (e & 1n) result = mod(result * square);
    square = mod(square * square);
  }
  return result;
};
const inverse = (value: bigint): bigint => power(value, P - 2n);
const D = mod(-121665n * inverse(121666n));
const SQRT_MINUS_ONE = power(2n, (P - 1n) / 4n);

/** A point in extended coordinates (x = X/Z, y = Y/Z, xy = T/Z), RFC 8032 §5.1.4. */
export interface EdwardsPoint {
  readonly X: bigint;
  readonly Y: bigint;
  readonly Z: bigint;
  readonly T: bigint;
}

const IDENTITY: EdwardsPoint = { X: 0n, Y: 1n, Z: 1n, T: 0n };

/** The point a 32-byte encoding stands for, or undefined unless it is a canonical encoding of a point (RFC 8032 §5.1.3). */
export function decodePoint(bytes: Uint8Array): EdwardsPoint | undefined {
  if (bytes.length !== 32) return undefined;
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(bytes[i]);
  const sign = y >> 255n;
  y &= (1n << 255n) - 1n;
  if (y >= P) return undefined;
  const u = mod(y * y - 1n);
  const v = mod(D * y * y + 1n);
  let x = mod(u * power(v, 3n) * power(u * power(v, 7n), (P - 5n) / 8n));
  if (mod(v * x * x) !== u) {
    if (mod(v * x * x) !== mod(-u)) return undefined;
    x = mod(x * SQRT_MINUS_ONE);
  }
  if (x === 0n && sign === 1n) return undefined;
  if ((x & 1n) !== sign) x = P - x;
  return { X: x, Y: y, Z: 1n, T: mod(x * y) };
}

/** The 32-byte encoding of a point. */
export function encodePoint(point: EdwardsPoint): Uint8Array {
  const zInverse = inverse(point.Z);
  const x = mod(point.X * zInverse);
  let value = mod(point.Y * zInverse) | ((x & 1n) << 255n);
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    bytes[i] = Number(value & 0xffn);
    value >>= 8n;
  }
  return bytes;
}

/** Point addition (complete for twisted Edwards curves with a = -1; also doubles). */
export function addPoints(p: EdwardsPoint, q: EdwardsPoint): EdwardsPoint {
  const a = mod((p.Y - p.X) * (q.Y - q.X));
  const b = mod((p.Y + p.X) * (q.Y + q.X));
  const c = mod(p.T * 2n * D * q.T);
  const d = mod(p.Z * 2n * q.Z);
  const e = b - a;
  const f = d - c;
  const g = d + c;
  const h = b + a;
  return { X: mod(e * f), Y: mod(g * h), T: mod(e * h), Z: mod(f * g) };
}

/** `scalar` times `point` (double-and-add; public inputs only). */
export function multiplyPoint(point: EdwardsPoint, scalar: bigint): EdwardsPoint {
  let result = IDENTITY;
  let addend = point;
  for (let k = scalar; k > 0n; k >>= 1n) {
    if (k & 1n) result = addPoints(result, addend);
    addend = addPoints(addend, addend);
  }
  return result;
}

const isIdentity = (point: EdwardsPoint): boolean => point.X === 0n && mod(point.Y - point.Z) === 0n;

/**
 * Whether `bytes` is a public key a signature can be checked against: the canonical encoding of a
 * point in the prime-order subgroup other than the identity (what the Symbol node requires). Rules
 * out the small-order keys every "signature" verifies against, and keys with a small-order component.
 */
export function isUsablePublicKey(bytes: Uint8Array): boolean {
  const point = decodePoint(bytes);
  return point !== undefined && !isIdentity(point) && isIdentity(multiplyPoint(point, L));
}

/** S, the second half of a signature, is not zero (the WebAssembly build refuses S = 0). */
const hasNonZeroS = (signature: Uint8Array): boolean => signature.length === 64 && signature.subarray(32).some(Boolean);

/** Verifies `signature` over `message` by `publicKey`, refusing what the Symbol node refuses (see above). */
export function verifySignature(publicKey: PublicKey, message: Uint8Array, signature: Signature): boolean {
  return (
    isUsablePublicKey(publicKey.bytes) &&
    hasNonZeroS(signature.bytes) &&
    new Verifier(publicKey).verify(message, signature)
  );
}

/** `facade.verifyTransaction` for the transaction's own signature, with the refusals of `verifySignature`. */
export function verifyTransactionSignature(facade: SymbolFacade, transaction: models.Transaction): boolean {
  return (
    isUsablePublicKey(transaction.signerPublicKey.bytes) &&
    hasNonZeroS(transaction.signature.bytes) &&
    facade.verifyTransaction(transaction, transaction.signature)
  );
}
