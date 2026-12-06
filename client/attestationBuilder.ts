import { PublicKey } from 'symbol-sdk';
import { SymbolFacade, models as sc } from 'symbol-sdk/symbol';
import type { KeyPair } from 'symbol-sdk/symbol';
import {
  decodeAttestationStrict,
  encodeAttestation,
  encodeRevocation,
  type Attestation,
  type Revocation,
} from '../src/directory/attestation.js';
import type { DirectoryNetwork } from '../src/directory/callsign.js';
import { addressOf, createAttestationAggregate, HEX } from './attestationVerify.js';
import { verifyTransactionSignature } from './signatureCheck.js';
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
  if (!verifyTransactionSignature(facade, aggregate)) {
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
