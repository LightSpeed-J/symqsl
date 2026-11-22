import { PublicKey, Signature } from 'symbol-sdk';
import { NetworkTimestamp, SymbolFacade, Verifier, models as sc } from 'symbol-sdk/symbol';
import type { Address, KeyPair } from 'symbol-sdk/symbol';
import {
  attestationKey,
  decodeAttestationStrict,
  decodeRevocationStrict,
  encodeAttestation,
  encodeRevocation,
  type Attestation,
  type Revocation,
} from '../src/directory/attestation.js';
import type { DirectoryNetwork } from '../src/directory/callsign.js';
import { applyFee, type BuiltTransaction } from './transactionBuilder.js';

// Building, cosigning and checking third-party attestations and revocations (TODO-023, design study
// docs/architecture/design-study-log-matching-and-directory.md §3.4/§3.5). The aggregate an attestor
// signs and the one a station cosigns come from the same `createAttestationAggregate`, and so does
// the one a verifier rebuilds from a confirmed transaction: the allowed shape can't drift apart, and
// anything else in an aggregate (say, a transfer out of the station's account) changes its hash.

/**
 * An attestation request must be cosigned and confirmed within the network's
 * `maxTransactionLifetime` (6h on the public testnet); 5h leaves the station time to cosign.
 */
export const ATTESTATION_DEADLINE_HOURS = 5;
/** A revocation only has to confirm within the next block or so. */
const REVOCATION_DEADLINE_HOURS = 2;

const HEX = (length: number) => new RegExp(`^[0-9a-fA-F]{${length}}$`);

function addressOf(facade: SymbolFacade, publicKey: PublicKey): Address {
  // See transactionBuilder.ts's createQslAggregate for why the SDK's `any`-typed return is asserted.
  return facade.network.publicKeyToAddress(publicKey) as Address;
}

/**
 * The only shape an attestation may have: an aggregate complete v3, signed by the attestor, whose
 * single embedded `account_metadata_transaction_v1` (signed by the attestor) writes the attestation
 * as a new entry under its key to the station's account.
 */
function createAttestationAggregate(params: {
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

/** What an attestor hands to the station: everything needed to rebuild and cosign it. */
export interface AttestationRequest {
  format: 'symqsl-attestation-request-v1';
  network: DirectoryNetwork;
  attestorPublicKey: string;
  stationPublicKey: string;
  callsign: string;
  method: string;
  validUntil: string;
  /** Decimal micro-XYM. */
  fee: string;
  /** Decimal network timestamp. */
  deadline: string;
  signature: string;
  hash: string;
}

/** The attestor's side: builds and signs an attestation for `stationPublicKey` to cosign. */
export function buildAttestationRequest(params: {
  facade: SymbolFacade;
  network: DirectoryNetwork;
  attestorKeyPair: KeyPair;
  stationPublicKeyHex: string;
  callsign: string;
  method: string;
  validUntil: string;
  feeMultiplier: bigint;
}): AttestationRequest {
  const { facade, network, attestorKeyPair } = params;
  if (!HEX(64).test(params.stationPublicKeyHex)) throw new Error('the station public key must be 64 hex digits');
  const stationPublicKey = new PublicKey(params.stationPublicKeyHex);
  if (stationPublicKey.toString() === attestorKeyPair.publicKey.toString()) {
    throw new Error('an attestor cannot attest its own account');
  }
  const attestation: Attestation = {
    network,
    callsign: params.callsign,
    method: params.method,
    validUntil: params.validUntil,
  };
  const aggregate = createAttestationAggregate({
    facade,
    attestorPublicKey: attestorKeyPair.publicKey,
    stationPublicKey,
    attestation,
    deadline: facade.now().addHours(ATTESTATION_DEADLINE_HOURS).timestamp,
  });
  // The station's cosignature comes later; the node judges the fee with it included.
  applyFee(aggregate, params.feeMultiplier, 1);
  const signature = facade.signTransaction(attestorKeyPair, aggregate);
  // Sets the signature on the aggregate (as the model type), so it hashes as signed.
  facade.transactionFactory.static.attachSignature(aggregate, signature);
  return {
    format: 'symqsl-attestation-request-v1',
    network,
    attestorPublicKey: attestorKeyPair.publicKey.toString(),
    stationPublicKey: stationPublicKey.toString(),
    callsign: decodeAttestationStrict(encodeAttestation(attestation)).callsign,
    method: attestation.method,
    validUntil: attestation.validUntil,
    fee: aggregate.fee.value.toString(),
    deadline: aggregate.deadline.value.toString(),
    signature: signature.toString(),
    hash: facade.hashTransaction(aggregate).toString(),
  };
}

/** Parses an attestation request file's text; anything else is an error. */
export function parseAttestationRequest(text: string): AttestationRequest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('the attestation request is not valid JSON');
  }
  const r = parsed as Partial<Record<keyof AttestationRequest, unknown>> | null;
  if (
    r?.format !== 'symqsl-attestation-request-v1' ||
    (r.network !== 'testnet' && r.network !== 'mainnet') ||
    typeof r.attestorPublicKey !== 'string' ||
    !HEX(64).test(r.attestorPublicKey) ||
    typeof r.stationPublicKey !== 'string' ||
    !HEX(64).test(r.stationPublicKey) ||
    typeof r.callsign !== 'string' ||
    typeof r.method !== 'string' ||
    typeof r.validUntil !== 'string' ||
    typeof r.fee !== 'string' ||
    !/^\d{1,20}$/.test(r.fee) ||
    typeof r.deadline !== 'string' ||
    !/^\d{1,20}$/.test(r.deadline) ||
    typeof r.signature !== 'string' ||
    !HEX(128).test(r.signature) ||
    typeof r.hash !== 'string' ||
    !HEX(64).test(r.hash)
  ) {
    throw new Error('this is not a symqsl-attestation-request-v1 file');
  }
  return r as AttestationRequest;
}

export type CheckedRequest =
  { ok: true; aggregate: sc.Transaction; attestation: Attestation; hash: string } | { ok: false; reason: string };

/**
 * The station's side, before cosigning (design study §3.4): rebuilds the attestation in the one
 * allowed shape with the station's *own* public key as the target and accepts only if the rebuild
 * hashes to the request's hash and the attestor's signature verifies. A request that adds anything
 * (say, a transfer of the station's funds or a multisig change) can't pass: cosigning an aggregate
 * approves every transaction in it.
 */
export function checkAttestationRequest(params: {
  facade: SymbolFacade;
  network: DirectoryNetwork;
  stationPublicKey: PublicKey;
  request: AttestationRequest;
}): CheckedRequest {
  const { facade, network, stationPublicKey, request } = params;
  if (request.network !== network) return { ok: false, reason: `it is for ${request.network}, not ${network}` };
  if (request.stationPublicKey.toUpperCase() !== stationPublicKey.toString()) {
    return { ok: false, reason: 'it is for another account than the key you entered' };
  }
  let aggregate: sc.Transaction;
  let attestation: Attestation;
  try {
    attestation = decodeAttestationStrict(
      encodeAttestation({
        network,
        callsign: request.callsign,
        method: request.method,
        validUntil: request.validUntil,
      }),
    );
    aggregate = createAttestationAggregate({
      facade,
      attestorPublicKey: new PublicKey(request.attestorPublicKey),
      stationPublicKey,
      attestation,
      deadline: BigInt(request.deadline),
    });
    aggregate.fee = new sc.Amount(BigInt(request.fee));
    aggregate.signature = new sc.Signature(Uint8Array.from(Buffer.from(request.signature, 'hex')));
  } catch (error) {
    return { ok: false, reason: `its attestation is invalid: ${error instanceof Error ? error.message : 'unknown'}` };
  }
  const hash = facade.hashTransaction(aggregate).toString();
  if (hash !== request.hash.toUpperCase()) {
    return { ok: false, reason: 'it is not exactly an attestation of your account (it may contain anything else)' };
  }
  if (!facade.verifyTransaction(aggregate, aggregate.signature)) {
    return { ok: false, reason: "the attestor's signature does not verify" };
  }
  return { ok: true, aggregate, attestation, hash };
}

/** Adds the station's cosignature to a checked attestation and returns the payload to announce. */
export function cosignAttestation(
  facade: SymbolFacade,
  checked: { aggregate: sc.Transaction },
  stationKeyPair: KeyPair,
): string {
  const { aggregate } = checked;
  const cosignature = facade.cosignTransaction(stationKeyPair, aggregate, false);
  (aggregate as sc.AggregateCompleteTransactionV3).cosignatures.push(cosignature);
  return facade.transactionFactory.static.attachSignature(aggregate, aggregate.signature);
}

/** The attestor's revocation (design study §3.4): a mosaic-free transfer to the station's address. */
export function buildRevocationTransfer(params: {
  facade: SymbolFacade;
  attestorKeyPair: KeyPair;
  stationPublicKeyHex: string;
  revocation: Revocation;
  feeMultiplier: bigint;
}): BuiltTransaction {
  const { facade, attestorKeyPair, revocation } = params;
  if (!HEX(64).test(params.stationPublicKeyHex)) throw new Error('the station public key must be 64 hex digits');
  const transfer = facade.transactionFactory.create({
    type: 'transfer_transaction_v1',
    signerPublicKey: attestorKeyPair.publicKey,
    fee: 0n,
    deadline: facade.now().addHours(REVOCATION_DEADLINE_HOURS).timestamp,
    recipientAddress: addressOf(facade, new PublicKey(params.stationPublicKeyHex)),
    mosaics: [],
    message: encodeRevocation(revocation),
  });
  applyFee(transfer, params.feeMultiplier);
  const signature = facade.signTransaction(attestorKeyPair, transfer);
  return {
    payloadJson: facade.transactionFactory.static.attachSignature(transfer, signature),
    hash: facade.hashTransaction(transfer).toString(),
    fee: BigInt(transfer.fee.value),
    deadline: BigInt(transfer.deadline.value),
  };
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
function confirmedUnixMs(facade: SymbolFacade, networkTimestamp: string, deadline: string): bigint | undefined {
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
    if (!facade.verifyTransaction(aggregate, aggregate.signature)) return undefined;
    if (!new Verifier(stationPublicKey).verify(hash.bytes, new Signature(cosignature.signature))) return undefined;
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
    if (!facade.verifyTransaction(transfer, transfer.signature)) return undefined;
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
