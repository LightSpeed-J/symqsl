import { PublicKey } from 'symbol-sdk';
import { Address, SymbolFacade, models as sc } from 'symbol-sdk/symbol';
import {
  decodeLogMessageStrict,
  MAX_LOG_ENTRIES,
  type LogMessage,
  type LogMessageKind,
  type LogTarget,
} from '../src/log/message.js';
import { addressOf, confirmedUnixMs, HEX } from './attestationVerify.js';
import { verifyTransactionSignature } from './signatureCheck.js';

// The one aggregate shape of log records, acknowledgements and revocations, and the check of
// confirmed ones (FR-6, TODO-048, design study docs/architecture/design-study-log-records.md §3.1,
// §4.1). Nothing here signs or reads a key: it is shared by the signing commands and by read-only
// ones that only verify.

/**
 * The largest aggregate, in bytes: its hex form and the JSON around it stay within the server's
 * 20 kB request body. Together with {@link MAX_LOG_ENTRIES} it keeps aggregates cheap to fetch for
 * the stations that must verify one entry of them.
 */
export const MAX_LOG_AGGREGATE_BYTES = 9_500;

export interface LogEntry {
  /** Base32, as shown to users. */
  recipientAddress: string;
  /** The whole transfer message, marker byte included. */
  message: Uint8Array;
}

interface DecodedEntry {
  recipientAddress: string;
  message: Uint8Array;
  decoded: LogMessage;
}

const targetId = (target: LogTarget): string => `${target.aggregate}:${target.index}`;

/** Decodes the entries and checks everything about them that the aggregate's shape demands. */
function checkedEntries(facade: SymbolFacade, signer: PublicKey, entries: readonly LogEntry[]): DecodedEntry[] {
  if (entries.length < 1 || entries.length > MAX_LOG_ENTRIES) {
    throw new Error(`a log aggregate holds 1 to ${MAX_LOG_ENTRIES} entries`);
  }
  const signerAddress = addressOf(facade, signer).toString();
  const decoded = entries.map(({ recipientAddress, message }) => {
    // Only the one canonical spelling: an address's last character has spare bits, so other spellings
    // name the same account and rebuild to the same hash, but would not compare equal later.
    if (
      !facade.network.isValidAddressString(recipientAddress) ||
      new Address(recipientAddress).toString() !== recipientAddress
    ) {
      throw new Error('a log entry must be addressed to an account on this network');
    }
    if (recipientAddress === signerAddress) throw new Error('a log entry must be addressed to another account');
    return { recipientAddress, message, decoded: decodeLogMessageStrict(message) };
  });
  const [first] = decoded;
  if (decoded.some((entry) => entry.decoded.kind !== first.decoded.kind)) {
    throw new Error('a log aggregate holds entries of one kind only');
  }
  const targets = decoded.flatMap((entry) => (entry.decoded.kind === 'record' ? [] : [targetId(entry.decoded)]));
  if (new Set(targets).size !== targets.length) throw new Error('a log aggregate names a record only once');
  return decoded;
}

/**
 * The only shape a log aggregate may have: an aggregate complete v3 whose embedded transfers are all
 * from its signer, carry no mosaics, and hold 1 to 25 strictly encoded messages of one kind. Shared
 * by the builder and {@link verifyConfirmedLogAggregate}, so the two can never drift apart. Throws for
 * entries that don't fit it. The fee is left 0 for the caller to set.
 */
export function createLogAggregate(params: {
  facade: SymbolFacade;
  signerPublicKey: PublicKey;
  entries: readonly LogEntry[];
  deadline: bigint;
}): sc.Transaction {
  const { facade, signerPublicKey, deadline } = params;
  const embedded = checkedEntries(facade, signerPublicKey, params.entries).map(({ recipientAddress, message }) =>
    facade.transactionFactory.createEmbedded({
      type: 'transfer_transaction_v1',
      signerPublicKey,
      recipientAddress: new Address(recipientAddress),
      mosaics: [],
      message,
    }),
  );
  const aggregate = facade.transactionFactory.create({
    type: 'aggregate_complete_transaction_v3',
    signerPublicKey,
    fee: 0n,
    deadline,
    transactionsHash: SymbolFacade.hashEmbeddedTransactions(embedded),
    transactions: embedded,
  });
  if (aggregate.size > MAX_LOG_AGGREGATE_BYTES) {
    throw new Error(`a log aggregate may be at most ${MAX_LOG_AGGREGATE_BYTES} bytes`);
  }
  return aggregate;
}

/** An aggregate's header, in bytes, and an embedded transfer's without its message. */
const AGGREGATE_HEADER_BYTES = 168;
const EMBEDDED_TRANSFER_BYTES = 80;

/** What one entry adds to an aggregate: the transfer, padded to a multiple of 8 bytes. */
function entryBytes(entry: LogEntry): number {
  return Math.ceil((EMBEDDED_TRANSFER_BYTES + entry.message.length) / 8) * 8;
}

/** The size of the aggregate that would hold `entries`, without building it. */
export function logAggregateBytes(entries: readonly LogEntry[]): number {
  return entries.reduce((bytes, entry) => bytes + entryBytes(entry), AGGREGATE_HEADER_BYTES);
}

/** Splits entries, in order, into groups that each fit one aggregate (by count and by size). */
export function packLogEntries<T extends LogEntry>(entries: readonly T[]): T[][] {
  const groups: T[][] = [];
  let bytes = 0;
  for (const entry of entries) {
    const added = entryBytes(entry);
    const group = groups.at(-1);
    if (group === undefined || group.length >= MAX_LOG_ENTRIES || bytes + added > MAX_LOG_AGGREGATE_BYTES) {
      groups.push([entry]);
      bytes = AGGREGATE_HEADER_BYTES + added;
    } else {
      group.push(entry);
      bytes += added;
    }
  }
  return groups;
}

/** A confirmed log aggregate as the server reports it. Untrusted: check it. */
export interface ConfirmedLogAggregateFields {
  hash: string;
  height: string;
  /** Network timestamp of the confirming block. */
  timestamp: string;
  signerPublicKey: string;
  signature: string;
  maxFee: string;
  deadline: string;
  entries: {
    /** Base32. */
    recipientAddress: string;
    /** Hex. */
    message: string;
  }[];
}

export interface VerifiedLogAggregate {
  /** Uppercase hex. */
  hash: string;
  /** Uppercase hex. */
  signerPublicKey: string;
  signerAddress: string;
  kind: LogMessageKind;
  /** In order: an entry's index is its position. */
  entries: DecodedEntry[];
  /** The server's word, like the fact that it was confirmed at all (design study §4.3). */
  height: bigint;
  /** When the confirming block was made, as Unix ms: the server's word, bounded by the signed deadline. */
  timestampMs: number;
}

const DECIMAL = /^\d{1,20}$/;
const MESSAGE = /^(?:[0-9a-fA-F]{2}){1,1024}$/;
const isMatch = (value: unknown, pattern: RegExp): boolean => typeof value === 'string' && pattern.test(value);

/**
 * Checks a reported confirmed aggregate by rebuilding it: the rebuild in the one allowed shape must
 * hash to `hash`, the one asked for, and the signer's signature must verify. The network and its
 * generation hash seed come from `facade` only. The confirmation time must fit the signed deadline.
 * Returns `undefined` for anything that doesn't hold up. The height, the time within that bound and
 * that it was confirmed at all are the server's word (design study §4.3).
 */
export function verifyConfirmedLogAggregate(
  facade: SymbolFacade,
  hash: string,
  fields: ConfirmedLogAggregateFields,
): VerifiedLogAggregate | undefined {
  try {
    if (
      !HEX(64).test(hash) ||
      !isMatch(fields.hash, HEX(64)) ||
      fields.hash.toUpperCase() !== hash.toUpperCase() ||
      !isMatch(fields.signerPublicKey, HEX(64)) ||
      !isMatch(fields.signature, HEX(128)) ||
      ![fields.height, fields.timestamp, fields.maxFee, fields.deadline].every((value) => isMatch(value, DECIMAL)) ||
      !Array.isArray(fields.entries) ||
      fields.entries.length > MAX_LOG_ENTRIES ||
      !fields.entries.every((entry) => typeof entry.recipientAddress === 'string' && isMatch(entry.message, MESSAGE))
    ) {
      return undefined;
    }
    const signer = new PublicKey(fields.signerPublicKey);
    const entries = checkedEntries(
      facade,
      signer,
      fields.entries.map(({ recipientAddress, message }) => ({
        recipientAddress,
        message: Uint8Array.from(Buffer.from(message, 'hex')),
      })),
    );
    const aggregate = createLogAggregate({
      facade,
      signerPublicKey: signer,
      entries,
      deadline: BigInt(fields.deadline),
    });
    aggregate.fee = new sc.Amount(BigInt(fields.maxFee));
    aggregate.signature = new sc.Signature(Uint8Array.from(Buffer.from(fields.signature, 'hex')));
    if (facade.hashTransaction(aggregate).toString() !== hash.toUpperCase()) return undefined;
    if (!verifyTransactionSignature(facade, aggregate)) return undefined;
    const timestampMs = confirmedUnixMs(facade, fields.timestamp, fields.deadline);
    if (timestampMs === undefined) return undefined;
    return {
      hash: hash.toUpperCase(),
      signerPublicKey: signer.toString(),
      signerAddress: addressOf(facade, signer).toString(),
      kind: entries[0].decoded.kind,
      entries,
      height: BigInt(fields.height),
      timestampMs: Number(timestampMs),
    };
  } catch {
    return undefined;
  }
}
