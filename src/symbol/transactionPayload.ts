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
  accountMetadata: 0x4144,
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
// then the embedded transactions, each padded to an 8-byte boundary, then any cosignatures.
const AGGREGATE_TRANSACTIONS_HASH_OFFSET = HEADER_SIZE + COMMON_BODY_SIZE;
const AGGREGATE_PAYLOAD_SIZE_OFFSET = AGGREGATE_TRANSACTIONS_HASH_OFFSET + HASH_SIZE;
const AGGREGATE_RESERVED_OFFSET = AGGREGATE_PAYLOAD_SIZE_OFFSET + 4;
const AGGREGATE_EMBEDDED_OFFSET = AGGREGATE_RESERVED_OFFSET + 4;
// Embedded transaction header: size (4), reserved (4), signer (32), reserved (4), version (1),
// network (1), type (2).
const EMBEDDED_SIGNER_OFFSET = 8;
const EMBEDDED_RESERVED_2_OFFSET = EMBEDDED_SIGNER_OFFSET + PUBLIC_KEY_SIZE;
const EMBEDDED_VERSION_OFFSET = EMBEDDED_RESERVED_2_OFFSET + 4;
const EMBEDDED_NETWORK_OFFSET = EMBEDDED_VERSION_OFFSET + 1;
const EMBEDDED_TYPE_OFFSET = EMBEDDED_NETWORK_OFFSET + 1;
const EMBEDDED_HEADER_SIZE = EMBEDDED_TYPE_OFFSET + 2;
// Transfer body: recipient address (24), message size (2), mosaic count (1), reserved (1 + 4),
// mosaics (16 each), message.
const ADDRESS_SIZE = 24;
const TRANSFER_MESSAGE_SIZE_OFFSET = EMBEDDED_HEADER_SIZE + ADDRESS_SIZE;
const TRANSFER_MOSAIC_COUNT_OFFSET = TRANSFER_MESSAGE_SIZE_OFFSET + 2;
const TRANSFER_RESERVED_OFFSET = TRANSFER_MOSAIC_COUNT_OFFSET + 1;
const TRANSFER_MOSAICS_OFFSET = TRANSFER_RESERVED_OFFSET + 1 + 4;
const MOSAIC_SIZE = 16;
// Account metadata body: target address (24), scoped metadata key (8), value size delta (int16),
// value size (uint16), value.
const METADATA_KEY_OFFSET = EMBEDDED_HEADER_SIZE + ADDRESS_SIZE;
const METADATA_VALUE_SIZE_DELTA_OFFSET = METADATA_KEY_OFFSET + 8;
const METADATA_VALUE_SIZE_OFFSET = METADATA_VALUE_SIZE_DELTA_OFFSET + 2;
const METADATA_VALUE_OFFSET = METADATA_VALUE_SIZE_OFFSET + 2;
/** Serialized size of one cosignature (version 8, signer 32, signature 64), as symbol-sdk's `Cosignature`. */
export const COSIGNATURE_SIZE = 104;

interface EmbeddedHeader {
  version: number;
  /** The network byte in the embedded header. */
  network: number;
  /** Uppercase hex. */
  signerPublicKey: string;
}

export interface EmbeddedTransfer extends EmbeddedHeader {
  kind: 'transfer';
  type: typeof TRANSACTION_TYPE.transfer;
  /** The raw 24-byte recipient address (uppercase hex). */
  recipientAddress: string;
  mosaicCount: number;
  message: Buffer;
}

export interface EmbeddedAccountMetadata extends EmbeddedHeader {
  kind: 'accountMetadata';
  type: typeof TRANSACTION_TYPE.accountMetadata;
  /** The raw 24-byte target address (uppercase hex). */
  targetAddress: string;
  scopedMetadataKey: bigint;
  /** Signed change in value size; equals the value's length for a new entry. */
  valueSizeDelta: number;
  /** For a new entry the value itself; for an update the XOR of old and new (symbol-sdk `metadataUpdateValue`). */
  value: Buffer;
}

export interface EmbeddedOther extends EmbeddedHeader {
  type: number;
  kind: 'other';
}

export type EmbeddedTransactionSummary = EmbeddedTransfer | EmbeddedAccountMetadata | EmbeddedOther;

/** Narrows a summary to a transfer. */
export function isEmbeddedTransfer(summary: EmbeddedTransactionSummary): summary is EmbeddedTransfer {
  return summary.kind === 'transfer';
}

/** The network byte in a transaction's (or aggregate's) own header. */
export function transactionNetwork(parsed: ParsedTransactionPayload): number {
  return parsed.bytes[VERSION_OFFSET + 1];
}

/** symbol-sdk's `MerkleHashBuilder`: pairwise SHA3-256, duplicating the last hash of an odd level. */
function merkleRoot(hashes: Buffer[]): Buffer {
  if (hashes.length === 0) return Buffer.alloc(HASH_SIZE);
  let level = hashes;
  while (level.length > 1) {
    const next: Buffer[] = [];
    for (let i = 0; i < level.length; i += 2) {
      next.push(
        createHash('sha3-256')
          .update(level[i])
          .update(level[i + 1] ?? level[i])
          .digest(),
      );
    }
    level = next;
  }
  return level[0];
}

function isAllZero(bytes: Buffer): boolean {
  return bytes.every((byte) => byte === 0);
}

/**
 * Lists the embedded transactions of a v3 aggregate payload (the layout symbol-sdk's
 * `AggregateBondedTransactionV3`/`AggregateCompleteTransactionV3` serialize), reading transfer and
 * account metadata bodies far enough to check a QSL submission or a callsign claim before anything
 * is announced. The embedded bytes are not covered by the aggregate's
 * hash or signature, only through its `transactionsHash`, so that Merkle root is recomputed and must
 * match — otherwise anyone could swap in bytes that pass these checks while the node sees others.
 * Reserved fields and padding must be zero, and (for a fresh submission) no cosignatures may follow.
 * Throws {@link MalformedPayloadError} on any inconsistency.
 */
export function embeddedTransactions(
  parsed: ParsedTransactionPayload,
  options: { allowCosignatures?: boolean } = {},
): EmbeddedTransactionSummary[] {
  if (!isAggregate(parsed.type) || parsed.version !== 3) {
    throw new MalformedPayloadError('not a version 3 aggregate transaction');
  }
  const { bytes } = parsed;
  if (bytes.length < AGGREGATE_EMBEDDED_OFFSET) {
    throw new MalformedPayloadError('aggregate payload is too short for its header');
  }
  if (bytes.readUInt32LE(AGGREGATE_RESERVED_OFFSET) !== 0) {
    throw new MalformedPayloadError('aggregate reserved field is not zero');
  }
  const end = AGGREGATE_EMBEDDED_OFFSET + bytes.readUInt32LE(AGGREGATE_PAYLOAD_SIZE_OFFSET);
  if (
    options.allowCosignatures === true
      ? end > bytes.length || (bytes.length - end) % COSIGNATURE_SIZE !== 0
      : end !== bytes.length
  ) {
    throw new MalformedPayloadError(
      options.allowCosignatures === true
        ? 'aggregate payload size does not leave whole cosignatures after the embedded transactions'
        : 'aggregate payload size does not match the payload (no cosignatures expected yet)',
    );
  }
  const result: EmbeddedTransactionSummary[] = [];
  const hashes: Buffer[] = [];
  let offset = AGGREGATE_EMBEDDED_OFFSET;
  while (offset < end) {
    if (offset + EMBEDDED_HEADER_SIZE > end) {
      throw new MalformedPayloadError('embedded transaction header runs past the aggregate payload');
    }
    const size = bytes.readUInt32LE(offset);
    const padding = (8 - (size % 8)) % 8;
    if (size < EMBEDDED_HEADER_SIZE || offset + size + padding > end) {
      throw new MalformedPayloadError('embedded transaction size is out of range');
    }
    const embedded = bytes.subarray(offset, offset + size);
    if (
      embedded.readUInt32LE(4) !== 0 ||
      embedded.readUInt32LE(EMBEDDED_RESERVED_2_OFFSET) !== 0 ||
      !isAllZero(bytes.subarray(offset + size, offset + size + padding))
    ) {
      throw new MalformedPayloadError('embedded transaction reserved fields or padding are not zero');
    }
    hashes.push(createHash('sha3-256').update(embedded).digest());
    const header: EmbeddedHeader = {
      version: embedded[EMBEDDED_VERSION_OFFSET],
      network: embedded[EMBEDDED_NETWORK_OFFSET],
      signerPublicKey: embedded
        .subarray(EMBEDDED_SIGNER_OFFSET, EMBEDDED_SIGNER_OFFSET + PUBLIC_KEY_SIZE)
        .toString('hex')
        .toUpperCase(),
    };
    const type = embedded.readUInt16LE(EMBEDDED_TYPE_OFFSET);
    let summary: EmbeddedTransactionSummary;
    if (type === TRANSACTION_TYPE.transfer) {
      if (size < TRANSFER_MOSAICS_OFFSET) throw new MalformedPayloadError('embedded transfer is too short');
      if (!isAllZero(embedded.subarray(TRANSFER_RESERVED_OFFSET, TRANSFER_MOSAICS_OFFSET))) {
        throw new MalformedPayloadError('embedded transfer reserved fields are not zero');
      }
      const messageSize = embedded.readUInt16LE(TRANSFER_MESSAGE_SIZE_OFFSET);
      const mosaicCount = embedded[TRANSFER_MOSAIC_COUNT_OFFSET];
      const messageOffset = TRANSFER_MOSAICS_OFFSET + mosaicCount * MOSAIC_SIZE;
      if (messageOffset + messageSize !== size) {
        throw new MalformedPayloadError('embedded transfer size does not match its mosaics and message');
      }
      summary = {
        ...header,
        kind: 'transfer',
        type: TRANSACTION_TYPE.transfer,
        recipientAddress: embedded
          .subarray(EMBEDDED_HEADER_SIZE, EMBEDDED_HEADER_SIZE + ADDRESS_SIZE)
          .toString('hex')
          .toUpperCase(),
        mosaicCount,
        message: embedded.subarray(messageOffset, messageOffset + messageSize),
      };
    } else if (type === TRANSACTION_TYPE.accountMetadata) {
      if (size < METADATA_VALUE_OFFSET) throw new MalformedPayloadError('embedded account metadata is too short');
      const valueSize = embedded.readUInt16LE(METADATA_VALUE_SIZE_OFFSET);
      if (METADATA_VALUE_OFFSET + valueSize !== size) {
        throw new MalformedPayloadError('embedded account metadata size does not match its value');
      }
      summary = {
        ...header,
        kind: 'accountMetadata',
        type: TRANSACTION_TYPE.accountMetadata,
        targetAddress: embedded
          .subarray(EMBEDDED_HEADER_SIZE, EMBEDDED_HEADER_SIZE + ADDRESS_SIZE)
          .toString('hex')
          .toUpperCase(),
        scopedMetadataKey: embedded.readBigUInt64LE(METADATA_KEY_OFFSET),
        valueSizeDelta: embedded.readInt16LE(METADATA_VALUE_SIZE_DELTA_OFFSET),
        value: embedded.subarray(METADATA_VALUE_OFFSET, METADATA_VALUE_OFFSET + valueSize),
      };
    } else {
      summary = { ...header, type, kind: 'other' };
    }
    result.push(summary);
    offset += size + padding;
  }
  const transactionsHash = bytes.subarray(AGGREGATE_TRANSACTIONS_HASH_OFFSET, AGGREGATE_PAYLOAD_SIZE_OFFSET);
  if (!merkleRoot(hashes).equals(transactionsHash)) {
    throw new MalformedPayloadError('embedded transactions do not match the signed transactions hash');
  }
  return result;
}

export interface ParsedCosignature {
  version: bigint;
  /** Uppercase hex. */
  signerPublicKey: string;
  signature: Buffer;
}

/**
 * The cosignatures after a v3 aggregate's embedded transactions (call {@link embeddedTransactions}
 * with `allowCosignatures` first: it checks the layout and the Merkle root). Each is version (8),
 * signer (32), signature (64); its signature is over the aggregate's 32-byte hash.
 */
export function aggregateCosignatures(parsed: ParsedTransactionPayload): ParsedCosignature[] {
  const { bytes } = parsed;
  const start = AGGREGATE_EMBEDDED_OFFSET + bytes.readUInt32LE(AGGREGATE_PAYLOAD_SIZE_OFFSET);
  if (start > bytes.length || (bytes.length - start) % COSIGNATURE_SIZE !== 0) {
    throw new MalformedPayloadError('aggregate cosignatures are malformed');
  }
  const result: ParsedCosignature[] = [];
  for (let offset = start; offset < bytes.length; offset += COSIGNATURE_SIZE) {
    result.push({
      version: bytes.readBigUInt64LE(offset),
      signerPublicKey: bytes
        .subarray(offset + 8, offset + 8 + PUBLIC_KEY_SIZE)
        .toString('hex')
        .toUpperCase(),
      signature: bytes.subarray(offset + 8 + PUBLIC_KEY_SIZE, offset + COSIGNATURE_SIZE),
    });
  }
  return result;
}

/** Verifies a cosignature over an aggregate hash (uppercase or lowercase hex). */
export function verifyCosignature(cosignature: ParsedCosignature, aggregateHash: string): boolean {
  return verifyEd25519(cosignature.signerPublicKey, Buffer.from(aggregateHash, 'hex'), cosignature.signature);
}

export interface TopLevelTransfer {
  version: number;
  network: number;
  /** The raw 24-byte recipient address (uppercase hex). */
  recipientAddress: string;
  mosaicCount: number;
  message: Buffer;
}

/**
 * The body of a top-level (not embedded) transfer: recipient (24), message size (2), mosaic count
 * (1), reserved (1 + 4), mosaics (16 each), message. Reserved fields must be zero and the sizes must
 * add up exactly. Throws {@link MalformedPayloadError} otherwise.
 */
export function topLevelTransfer(parsed: ParsedTransactionPayload): TopLevelTransfer {
  if (parsed.type !== TRANSACTION_TYPE.transfer) throw new MalformedPayloadError('not a transfer transaction');
  const { bytes } = parsed;
  const body = HEADER_SIZE + COMMON_BODY_SIZE;
  const mosaicsOffset = body + ADDRESS_SIZE + 2 + 1 + 1 + 4;
  if (bytes.length < mosaicsOffset) throw new MalformedPayloadError('transfer is too short');
  if (!isAllZero(bytes.subarray(body + ADDRESS_SIZE + 3, mosaicsOffset))) {
    throw new MalformedPayloadError('transfer reserved fields are not zero');
  }
  const messageSize = bytes.readUInt16LE(body + ADDRESS_SIZE);
  const mosaicCount = bytes[body + ADDRESS_SIZE + 2];
  const messageOffset = mosaicsOffset + mosaicCount * MOSAIC_SIZE;
  if (messageOffset + messageSize !== bytes.length) {
    throw new MalformedPayloadError('transfer size does not match its mosaics and message');
  }
  return {
    version: parsed.version,
    network: bytes[VERSION_OFFSET + 1],
    recipientAddress: bytes
      .subarray(body, body + ADDRESS_SIZE)
      .toString('hex')
      .toUpperCase(),
    mosaicCount,
    message: bytes.subarray(messageOffset, messageOffset + messageSize),
  };
}
