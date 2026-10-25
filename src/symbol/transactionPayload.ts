import { createHash } from 'node:crypto';
import { verifyEd25519 } from '../auth/ed25519.js';

// Byte layout of a serialized Symbol transaction, mirroring symbol-sdk's `SymbolFacade`
// `transactionDataBuffer` (sdk/javascript/src/facade/SymbolFacade.js) so the server can hash and
// verify a client-signed payload without depending on symbol-sdk (see `src/auth/ed25519.ts` for why
// the server stays symbol-sdk-free). `transactionPayload.test.ts` cross-checks every function here
// against real symbol-sdk-built transactions, so a drift from the SDK fails loudly.
const SIZE_OFFSET = 0;
const SIGNATURE_OFFSET = 8; // after size (4) + verifiable_entity_header_reserved_1 (4)
const SIGNATURE_SIZE = 64;
const SIGNER_OFFSET = SIGNATURE_OFFSET + SIGNATURE_SIZE;
const PUBLIC_KEY_SIZE = 32;
const HEADER_SIZE = SIGNER_OFFSET + PUBLIC_KEY_SIZE + 4; // + entity_body_reserved_1 (4)
const VERSION_OFFSET = HEADER_SIZE;
const TYPE_OFFSET = HEADER_SIZE + 2; // after version (1) + network (1)
const FEE_OFFSET = HEADER_SIZE + 4; // after version/network/type
const DEADLINE_OFFSET = FEE_OFFSET + 8;
// version/network/type (4) + fee (8) + deadline (8)
const COMMON_BODY_SIZE = 4 + 8 + 8;
const HASH_SIZE = 32;
// An aggregate's hashed/signed data stops after its transactionsHash (and, from v3 on, the
// payload_size field) — embedded transactions and cosignatures are deliberately excluded, which is
// what lets cosigners sign the hash without the full body.
const PRE_V3_AGGREGATE_HASHED_SIZE = COMMON_BODY_SIZE + HASH_SIZE;
const AGGREGATE_HASHED_SIZE = PRE_V3_AGGREGATE_HASHED_SIZE + 4;

export const TRANSACTION_TYPE = {
  aggregateComplete: 0x4141,
  aggregateBonded: 0x4241,
  hashLock: 0x4148,
  transfer: 0x4154,
} as const;

// Hash lock body: mosaic id (8), amount (8), duration (8), then the locked hash.
const HASH_LOCK_MOSAIC_ID_OFFSET = HEADER_SIZE + COMMON_BODY_SIZE;
const HASH_LOCK_AMOUNT_OFFSET = HASH_LOCK_MOSAIC_ID_OFFSET + 8;
const HASH_LOCK_DURATION_OFFSET = HASH_LOCK_AMOUNT_OFFSET + 8;
const HASH_LOCK_HASH_OFFSET = HASH_LOCK_DURATION_OFFSET + 8;

const HEX_PATTERN = /^(?:[0-9a-fA-F]{2})+$/;

/** Thrown when a signed transaction payload is structurally malformed. */
export class MalformedPayloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MalformedPayloadError';
  }
}

export interface ParsedTransactionPayload {
  bytes: Buffer;
  type: number;
  version: number;
  signerPublicKey: string;
  signature: Buffer;
  /** The max fee the signer agreed to pay, in micro-XYM. */
  fee: bigint;
  /** Network timestamp (ms since the network's epoch) after which the transaction is invalid. */
  deadline: bigint;
}

/** Decodes a hex transaction payload and checks the fields every Symbol transaction must have. */
export function parseTransactionPayload(payloadHex: string): ParsedTransactionPayload {
  if (!HEX_PATTERN.test(payloadHex)) {
    throw new MalformedPayloadError('payload must be a non-empty, even-length hex string');
  }
  const bytes = Buffer.from(payloadHex, 'hex');
  if (bytes.length < HEADER_SIZE + COMMON_BODY_SIZE) {
    throw new MalformedPayloadError(`payload is too short to be a Symbol transaction (${bytes.length} bytes)`);
  }
  if (bytes.readUInt32LE(SIZE_OFFSET) !== bytes.length) {
    throw new MalformedPayloadError('payload size field does not match its actual length');
  }
  const parsed = {
    bytes,
    type: bytes.readUInt16LE(TYPE_OFFSET),
    version: bytes[VERSION_OFFSET],
    signerPublicKey: bytes
      .subarray(SIGNER_OFFSET, SIGNER_OFFSET + PUBLIC_KEY_SIZE)
      .toString('hex')
      .toUpperCase(),
    signature: bytes.subarray(SIGNATURE_OFFSET, SIGNATURE_OFFSET + SIGNATURE_SIZE),
    fee: bytes.readBigUInt64LE(FEE_OFFSET),
    deadline: bytes.readBigUInt64LE(DEADLINE_OFFSET),
  };
  // Checked here, not lazily while hashing, so every malformed-payload case surfaces from this one
  // function and callers only need to translate `MalformedPayloadError` in one place.
  if (bytes.length < transactionDataEnd(parsed)) {
    throw new MalformedPayloadError('aggregate payload is too short to contain its transactions hash');
  }
  return parsed;
}

function isAggregate(type: number): boolean {
  return type === TRANSACTION_TYPE.aggregateBonded || type === TRANSACTION_TYPE.aggregateComplete;
}

function transactionDataEnd(parsed: Pick<ParsedTransactionPayload, 'bytes' | 'type' | 'version'>): number {
  if (!isAggregate(parsed.type)) return parsed.bytes.length;
  return HEADER_SIZE + (parsed.version >= 3 ? AGGREGATE_HASHED_SIZE : PRE_V3_AGGREGATE_HASHED_SIZE);
}

/** The bytes symbol-sdk both signs (prefixed by the generation hash seed) and hashes. */
function transactionData(parsed: ParsedTransactionPayload): Buffer {
  return parsed.bytes.subarray(HEADER_SIZE, transactionDataEnd(parsed));
}

/** Computes the transaction hash exactly as `SymbolFacade.hashTransaction` does (uppercase hex). */
export function computeTransactionHash(parsed: ParsedTransactionPayload, generationHashSeed: Buffer): string {
  return createHash('sha3-256')
    .update(parsed.signature)
    .update(parsed.bytes.subarray(SIGNER_OFFSET, SIGNER_OFFSET + PUBLIC_KEY_SIZE))
    .update(generationHashSeed)
    .update(transactionData(parsed))
    .digest('hex')
    .toUpperCase();
}

/** Verifies the signer's Ed25519 signature exactly as `SymbolFacade.verifyTransaction` does. */
export function verifyTransactionSignature(parsed: ParsedTransactionPayload, generationHashSeed: Buffer): boolean {
  const signingPayload = Buffer.concat([generationHashSeed, transactionData(parsed)]);
  return verifyEd25519(parsed.signerPublicKey, signingPayload, parsed.signature);
}

export interface HashLockDetails {
  mosaicId: bigint;
  /** Locked amount, in the mosaic's atomic units (micro-XYM for the currency mosaic). */
  amount: bigint;
  durationBlocks: bigint;
  /** The aggregate transaction hash the lock locks funds against (uppercase hex). */
  lockedHash: string;
}

/** Reads the body fields of a hash lock transaction. */
export function hashLockDetails(parsed: ParsedTransactionPayload): HashLockDetails {
  if (parsed.type !== TRANSACTION_TYPE.hashLock) {
    throw new MalformedPayloadError('not a hash lock transaction');
  }
  if (parsed.bytes.length !== HASH_LOCK_HASH_OFFSET + HASH_SIZE) {
    throw new MalformedPayloadError('hash lock payload has an unexpected length');
  }
  return {
    mosaicId: parsed.bytes.readBigUInt64LE(HASH_LOCK_MOSAIC_ID_OFFSET),
    amount: parsed.bytes.readBigUInt64LE(HASH_LOCK_AMOUNT_OFFSET),
    durationBlocks: parsed.bytes.readBigUInt64LE(HASH_LOCK_DURATION_OFFSET),
    lockedHash: parsed.bytes
      .subarray(HASH_LOCK_HASH_OFFSET, HASH_LOCK_HASH_OFFSET + HASH_SIZE)
      .toString('hex')
      .toUpperCase(),
  };
}

// Aggregate v3 body after the common fields: transactions hash (32), payload size (4), reserved (4),
// then the embedded transactions, each padded to an 8-byte boundary.
const AGGREGATE_PAYLOAD_SIZE_OFFSET = HEADER_SIZE + COMMON_BODY_SIZE + HASH_SIZE;
const AGGREGATE_EMBEDDED_OFFSET = AGGREGATE_PAYLOAD_SIZE_OFFSET + 4 + 4;
// Embedded transaction header: size (4), reserved (4), signer (32), reserved (4), version/network (2), type (2).
const EMBEDDED_SIGNER_OFFSET = 8;
const EMBEDDED_TYPE_OFFSET = EMBEDDED_SIGNER_OFFSET + PUBLIC_KEY_SIZE + 4 + 2;
const EMBEDDED_HEADER_SIZE = EMBEDDED_TYPE_OFFSET + 2;
// Transfer body: recipient address (24), message size (2), mosaic count (1), reserved (1 + 4),
// mosaics (16 each), message.
const ADDRESS_SIZE = 24;
const TRANSFER_MESSAGE_SIZE_OFFSET = EMBEDDED_HEADER_SIZE + ADDRESS_SIZE;
const TRANSFER_MOSAIC_COUNT_OFFSET = TRANSFER_MESSAGE_SIZE_OFFSET + 2;
const TRANSFER_MOSAICS_OFFSET = TRANSFER_MOSAIC_COUNT_OFFSET + 1 + 1 + 4;
const MOSAIC_SIZE = 16;

export interface EmbeddedTransactionSummary {
  type: number;
  /** Uppercase hex. */
  signerPublicKey: string;
  /** Transfers only: the raw 24-byte recipient address (uppercase hex). */
  recipientAddress?: string;
  /** Transfers only. */
  mosaicCount?: number;
  /** Transfers only: the message bytes. */
  message?: Buffer;
}

/**
 * Lists the embedded transactions of a v3 aggregate payload (the layout symbol-sdk's
 * `AggregateBondedTransactionV3` serializes), reading transfer bodies far enough to check a QSL
 * submission before anything is announced. Throws {@link MalformedPayloadError} on any layout
 * inconsistency, so a payload the node would parse differently can't slip through.
 */
export function embeddedTransactions(parsed: ParsedTransactionPayload): EmbeddedTransactionSummary[] {
  if (!isAggregate(parsed.type) || parsed.version !== 3) {
    throw new MalformedPayloadError('not a version 3 aggregate transaction');
  }
  const { bytes } = parsed;
  if (bytes.length < AGGREGATE_EMBEDDED_OFFSET) {
    throw new MalformedPayloadError('aggregate payload is too short for its header');
  }
  const end = AGGREGATE_EMBEDDED_OFFSET + bytes.readUInt32LE(AGGREGATE_PAYLOAD_SIZE_OFFSET);
  if (end > bytes.length) {
    throw new MalformedPayloadError('aggregate payload size exceeds the payload');
  }
  const result: EmbeddedTransactionSummary[] = [];
  let offset = AGGREGATE_EMBEDDED_OFFSET;
  while (offset < end) {
    if (offset + EMBEDDED_HEADER_SIZE > end) {
      throw new MalformedPayloadError('embedded transaction header runs past the aggregate payload');
    }
    const size = bytes.readUInt32LE(offset);
    if (size < EMBEDDED_HEADER_SIZE || offset + size > end) {
      throw new MalformedPayloadError('embedded transaction size is out of range');
    }
    const embedded = bytes.subarray(offset, offset + size);
    const summary: EmbeddedTransactionSummary = {
      type: embedded.readUInt16LE(EMBEDDED_TYPE_OFFSET),
      signerPublicKey: embedded
        .subarray(EMBEDDED_SIGNER_OFFSET, EMBEDDED_SIGNER_OFFSET + PUBLIC_KEY_SIZE)
        .toString('hex')
        .toUpperCase(),
    };
    if (summary.type === TRANSACTION_TYPE.transfer) {
      if (size < TRANSFER_MOSAICS_OFFSET) throw new MalformedPayloadError('embedded transfer is too short');
      const messageSize = embedded.readUInt16LE(TRANSFER_MESSAGE_SIZE_OFFSET);
      const mosaicCount = embedded[TRANSFER_MOSAIC_COUNT_OFFSET];
      const messageOffset = TRANSFER_MOSAICS_OFFSET + mosaicCount * MOSAIC_SIZE;
      if (messageOffset + messageSize !== size) {
        throw new MalformedPayloadError('embedded transfer size does not match its mosaics and message');
      }
      summary.recipientAddress = embedded
        .subarray(EMBEDDED_HEADER_SIZE, EMBEDDED_HEADER_SIZE + ADDRESS_SIZE)
        .toString('hex')
        .toUpperCase();
      summary.mosaicCount = mosaicCount;
      summary.message = embedded.subarray(messageOffset, messageOffset + messageSize);
    }
    result.push(summary);
    offset += size + ((8 - (size % 8)) % 8);
  }
  if (offset !== end) throw new MalformedPayloadError('embedded transactions do not fill the aggregate payload');
  return result;
}
