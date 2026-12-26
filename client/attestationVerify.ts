import { PublicKey, Signature } from 'symbol-sdk';
import { NetworkTimestamp, SymbolFacade, models as sc } from 'symbol-sdk/symbol';
import type { Address } from 'symbol-sdk/symbol';
import {
  attestationKey,
  decodeAttestationStrict,
  decodeRevocationStrict,
  encodeAttestation,
  type Attestation,
  type Revocation,
} from '../src/directory/attestation.js';
import type { DirectoryNetwork } from '../src/directory/callsign.js';
import { verifySignature, verifyTransactionSignature } from './signatureCheck.js';

// The one attestation shape and the checks of confirmed attestations and revocations a verifier
// runs (TODO-023). Nothing here signs or reads a key: it is shared by the signing builder
// (attestationBuilder.ts) and by read-only commands that only verify (TODO-066, design study §5.1).

export const HEX = (length: number) => new RegExp(`^[0-9a-fA-F]{${length}}$`);

export function addressOf(facade: SymbolFacade, publicKey: PublicKey): Address {
  // See qslCard.ts's createQslAggregate for why the SDK's `any`-typed return is asserted.
  return facade.network.publicKeyToAddress(publicKey) as Address;
}

/**
 * The only shape an attestation may have: an aggregate complete v3, signed by the attestor, whose
 * single embedded `account_metadata_transaction_v1` (signed by the attestor) writes the attestation
 * as a new entry under its key to the station's account.
 */
export function createAttestationAggregate(params: {
  facade: SymbolFacade;
  attestorPublicKey: PublicKey;
  stationPublicKey: PublicKey;
  attestation: Attestation;
  deadline: bigint;
}): sc.Transaction {
  const { facade, attestorPublicKey, stationPublicKey, attestation, deadline } = params;
  const value = encodeAttestation(attestation);
  const metadata = facade.transactionFactory.createEmbedded({
    type: 'account_metadata_transaction_v1',
    signerPublicKey: attestorPublicKey,
    targetAddress: addressOf(facade, stationPublicKey),
    scopedMetadataKey: attestationKey(attestation.callsign, attestation.validUntil),
    valueSizeDelta: value.length,
    value,
  });
  const embedded = [metadata];
  return facade.transactionFactory.create({
    type: 'aggregate_complete_transaction_v3',
    signerPublicKey: attestorPublicKey,
    fee: 0n,
    deadline,
    transactionsHash: SymbolFacade.hashEmbeddedTransactions(embedded),
    transactions: embedded,
  });
}

/** A confirmed attestation as `GET /callsigns/attestations` reports it. Untrusted: check it. */
export interface ConfirmedAttestationFields {
  hash: string;
  height: string;
  /** Network timestamp of the confirming block. */
  timestamp: string;
  signerPublicKey: string;
  signature: string;
  maxFee: string;
  deadline: string;
  cosignatures: { version: string; signerPublicKey: string; signature: string }[];
  /** The embedded metadata value (hex). */
  value: string;
}

/** A confirmed revocation as `GET /callsigns/attestations` reports it. Untrusted: check it. */
export interface ConfirmedRevocationFields {
  hash: string;
  height: string;
  timestamp: string;
  signerPublicKey: string;
  signature: string;
  maxFee: string;
  deadline: string;
  /** The transfer message (hex). */
  message: string;
}

/**
 * How long before its deadline a transaction can be confirmed: attestations (aggregate complete) and
 * revocations (transfers) are bound by `maxTransactionLifetime`, 6h on the public networks; one
 * more hour of slack for clocks.
 */
const MAX_LIFETIME_MS = 7n * 60n * 60n * 1000n;
/** Allowed clock difference between this computer and the network. */
const CLOCK_SLACK_MS = 10 * 60 * 1000;

/**
 * A server-reported confirmation time as Unix ms, or undefined when it can't be true: after the
 * transaction's own signed deadline, more than {@link MAX_LIFETIME_MS} before it, or in the
 * future. The signed deadline bounds what a hostile server can claim — e.g. a revocation reported as
 * confirmed far in the future, to push its effect past "now" (security-critic, TODO-023).
 */
export function confirmedUnixMs(facade: SymbolFacade, networkTimestamp: string, deadline: string): bigint | undefined {
  const timestamp = BigInt(networkTimestamp);
  const signedDeadline = BigInt(deadline);
  if (timestamp > signedDeadline || timestamp + MAX_LIFETIME_MS < signedDeadline) return undefined;
  const unix = facade.network.toDatetime(new NetworkTimestamp(timestamp)).getTime();
  if (!Number.isFinite(unix) || unix > Date.now() + CLOCK_SLACK_MS) return undefined;
  return BigInt(unix);
}

export interface VerifiedAttestation {
  attestorPublicKey: string;
  stationPublicKey: string;
  attestation: Attestation;
  height: bigint;
  /** When the confirming block was made, as Unix ms. */
  timestampMs: bigint;
}

export interface VerifiedRevocation {
  attestorPublicKey: string;
  revocation: Revocation;
  height: bigint;
  timestampMs: bigint;
}

function wellFormed(fields: Record<string, unknown>, patterns: Record<string, RegExp>): boolean {
  return Object.entries(patterns).every(
    ([key, pattern]) => typeof fields[key] === 'string' && pattern.test(fields[key]),
  );
}

/**
 * Checks a reported confirmed attestation by rebuilding it (design study §3.5 (2)): the rebuild in
 * the one allowed shape, with the attestor as signer and the station as the single cosigner, must
 * hash to the reported hash, and both the attestor's signature and the station's cosignature must
 * verify. The station's cosignature is its own consent to the mapping. Returns `undefined` for
 * anything that doesn't hold up. The confirmation time must fit the signed deadline. The height,
 * and that it was confirmed at all, are the server's word: a server can hide entries (the residual
 * risk D2 accepts) and, until stage 2 (several servers or state proofs), could also claim an entry
 * signed with a leaked attestor key was confirmed below the user's cutoff height — the cutoff only
 * holds against an honest server.
 */
export function verifyConfirmedAttestation(
  facade: SymbolFacade,
  network: DirectoryNetwork,
  fields: ConfirmedAttestationFields,
): VerifiedAttestation | undefined {
  const record = fields as unknown as Record<string, unknown>;
  if (
    !wellFormed(record, {
      hash: HEX(64),
      height: /^\d{1,20}$/,
      timestamp: /^\d{1,20}$/,
      signerPublicKey: HEX(64),
      signature: HEX(128),
      maxFee: /^\d{1,20}$/,
      deadline: /^\d{1,20}$/,
      value: /^(?:[0-9a-fA-F]{2}){1,1024}$/,
    }) ||
    !Array.isArray(fields.cosignatures) ||
    fields.cosignatures.length !== 1
  ) {
    return undefined;
  }
  const [cosignature] = fields.cosignatures;
  if (
    !wellFormed(cosignature, {
      version: /^0$/,
      signerPublicKey: HEX(64),
      signature: HEX(128),
    })
  ) {
    return undefined;
  }
  try {
    const attestation = decodeAttestationStrict(Buffer.from(fields.value, 'hex'));
    if (attestation.network !== network) return undefined;
    const stationPublicKey = new PublicKey(cosignature.signerPublicKey);
    const aggregate = createAttestationAggregate({
      facade,
      attestorPublicKey: new PublicKey(fields.signerPublicKey),
      stationPublicKey,
      attestation,
      deadline: BigInt(fields.deadline),
    });
    aggregate.fee = new sc.Amount(BigInt(fields.maxFee));
    aggregate.signature = new sc.Signature(Uint8Array.from(Buffer.from(fields.signature, 'hex')));
    const hash = facade.hashTransaction(aggregate);
    if (hash.toString() !== fields.hash.toUpperCase()) return undefined;
    if (!verifyTransactionSignature(facade, aggregate)) return undefined;
    if (!verifySignature(stationPublicKey, hash.bytes, new Signature(cosignature.signature))) return undefined;
    if (stationPublicKey.toString() === fields.signerPublicKey.toUpperCase()) return undefined;
    const timestampMs = confirmedUnixMs(facade, fields.timestamp, fields.deadline);
    if (timestampMs === undefined) return undefined;
    return {
      attestorPublicKey: fields.signerPublicKey.toUpperCase(),
      stationPublicKey: stationPublicKey.toString(),
      attestation,
      height: BigInt(fields.height),
      timestampMs,
    };
  } catch {
    return undefined;
  }
}

/**
 * Checks a reported confirmed revocation the same way: the rebuilt transfer from the attestor to
 * `stationPublicKey`'s address, without mosaics, carrying the strictly decoded revocation, must hash
 * to the reported hash and the attestor's signature must verify.
 */
export function verifyConfirmedRevocation(
  facade: SymbolFacade,
  network: DirectoryNetwork,
  stationPublicKey: PublicKey,
  fields: ConfirmedRevocationFields,
): VerifiedRevocation | undefined {
  if (
    !wellFormed(fields as unknown as Record<string, unknown>, {
      hash: HEX(64),
      height: /^\d{1,20}$/,
      timestamp: /^\d{1,20}$/,
      signerPublicKey: HEX(64),
      signature: HEX(128),
      maxFee: /^\d{1,20}$/,
      deadline: /^\d{1,20}$/,
      message: /^(?:[0-9a-fA-F]{2}){1,1024}$/,
    })
  ) {
    return undefined;
  }
  try {
    const message = Uint8Array.from(Buffer.from(fields.message, 'hex'));
    const revocation = decodeRevocationStrict(message);
    if (revocation.network !== network) return undefined;
    const transfer = facade.transactionFactory.create({
      type: 'transfer_transaction_v1',
      signerPublicKey: new PublicKey(fields.signerPublicKey),
      fee: BigInt(fields.maxFee),
      deadline: BigInt(fields.deadline),
      recipientAddress: addressOf(facade, stationPublicKey),
      mosaics: [],
      message,
    });
    transfer.signature = new sc.Signature(Uint8Array.from(Buffer.from(fields.signature, 'hex')));
    if (facade.hashTransaction(transfer).toString() !== fields.hash.toUpperCase()) return undefined;
    if (!verifyTransactionSignature(facade, transfer)) return undefined;
    const timestampMs = confirmedUnixMs(facade, fields.timestamp, fields.deadline);
    if (timestampMs === undefined) return undefined;
    return {
      attestorPublicKey: fields.signerPublicKey.toUpperCase(),
      revocation,
      height: BigInt(fields.height),
      timestampMs,
    };
  } catch {
    return undefined;
  }
}
