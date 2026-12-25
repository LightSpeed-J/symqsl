import { PublicKey } from 'symbol-sdk';
import type { SymbolFacade } from 'symbol-sdk/symbol';
import { looksLikeRevocation, SEARCH_HEIGHT_PATTERN } from '../src/directory/attestation.js';
import type { DirectoryNetwork } from '../src/directory/callsign.js';
import { lookupAttestations } from './apiClient.js';
import {
  verifyConfirmedAttestation,
  verifyConfirmedRevocation,
  type ConfirmedAttestationFields,
  type ConfirmedRevocationFields,
} from './attestationVerify.js';
import { judgeAttestation, type JudgedAt, type Judgment, type TrustedAttestor } from './attestationJudgment.js';

// Asks the server for each trusted attestor's attestations of and revocations to a station, checks
// every entry locally, and judges the mapping (TODO-023). The server only finds candidates: it can
// hide entries (residual risk D2) but can't make anything "attested" that the attestor and the
// station did not both sign.

/** At most this many trusted attestors are asked about per check (each is one server lookup). */
export const MAX_ATTESTORS_PER_CHECK = 10;

export interface AttestationCheck extends Judgment {
  /** Trusted attestors whose entries could not be read or were incomplete (their attestations don't count). */
  unknown: TrustedAttestor[];
}

/**
 * The attestor's cutoff as a bound for the server's search, so that transfers sent after it with a
 * leaked key can't crowd out the revocations before it. Safety doesn't depend on it: everything after
 * the cutoff is ignored below whatever the server returns, so a cutoff the search can't take is left out.
 */
function searchHeight(attestor: TrustedAttestor): string | undefined {
  const height = attestor.cutoffHeight?.toString();
  return height !== undefined && SEARCH_HEIGHT_PATTERN.test(height) ? height : undefined;
}

/** Judges whether `stationPublicKey` is attested as `callsign` at `at` by any trusted attestor. */
export async function checkAttestations(params: {
  serverUrl: string;
  facade: SymbolFacade;
  network: DirectoryNetwork;
  stationPublicKey: string;
  callsign: string;
  at: JudgedAt;
  trusted: readonly TrustedAttestor[];
}): Promise<AttestationCheck> {
  const { serverUrl, facade, network, callsign, at } = params;
  const station = params.stationPublicKey.toUpperCase();
  const result: AttestationCheck = { attestedBy: [], revoked: [], unknown: [] };
  const attestors = params.trusted.slice(0, MAX_ATTESTORS_PER_CHECK);
  result.unknown.push(...params.trusted.slice(MAX_ATTESTORS_PER_CHECK));
  const stationKey = new PublicKey(station);
  const answers = await Promise.allSettled(
    attestors.map((attestor) => lookupAttestations(serverUrl, station, attestor.publicKey, searchHeight(attestor))),
  );
  answers.forEach((answer, index) => {
    const attestor = attestors[index];
    if (answer.status === 'rejected') {
      result.unknown.push(attestor);
      return;
    }
    const lookup = answer.value as Partial<typeof answer.value> | null;
    if (typeof lookup !== 'object' || lookup === null) {
      result.unknown.push(attestor);
      return;
    }
    const reportedAttestations: unknown = lookup.attestations;
    const reportedRevocations: unknown = lookup.revocations;
    // Only a well-formed list the server explicitly calls complete counts as complete; anything
    // else, or a revocation that came back but doesn't hold up (perhaps a real one the server
    // garbled), makes the result uncertain (design study §3.5 (4)).
    if (!Array.isArray(reportedAttestations) || !Array.isArray(reportedRevocations)) {
      result.unknown.push(attestor);
      return;
    }
    // Only entries that claim to be revocations and fall within the attestor's cutoff matter: an
    // attestor's other transfers, or anything after a cutoff the user set because the key leaked,
    // can't make the list incomplete (security-critic, TODO-023).
    const relevant = (reportedRevocations as ConfirmedRevocationFields[]).filter(
      (fields) =>
        typeof fields.message === 'string' &&
        looksLikeRevocation(fields.message) &&
        !(
          attestor.cutoffHeight !== undefined &&
          typeof fields.height === 'string' &&
          /^\d{1,20}$/.test(fields.height) &&
          BigInt(fields.height) > attestor.cutoffHeight
        ),
    );
    const verifiedRevocations = relevant
      .map((fields) => verifyConfirmedRevocation(facade, network, stationKey, fields))
      .filter((verified) => verified !== undefined);
    const revocationsComplete = lookup.revocationsTruncated === false && verifiedRevocations.length === relevant.length;
    const judgment = judgeAttestation({
      stationPublicKey: station,
      callsign,
      at,
      trusted: [attestor],
      attestations: (reportedAttestations as ConfirmedAttestationFields[])
        .map((fields) => verifyConfirmedAttestation(facade, network, fields))
        .filter((verified) => verified !== undefined),
      revocations: verifiedRevocations,
      revocationsComplete,
    });
    if (!revocationsComplete || lookup.attestationsTruncated !== false) result.unknown.push(attestor);
    result.attestedBy.push(...judgment.attestedBy);
    result.revoked.push(...judgment.revoked);
  });
  return result;
}

/** One line describing a judgment, for display (attestor names are the user's own, ASCII). */
export function describeAttestation(callsign: string, check: AttestationCheck): string {
  if (check.attestedBy.length > 0) {
    const names = check.attestedBy.map((by) => `${by.attestor.name} (${by.method}, until ${by.validUntil})`);
    return `${callsign} is ATTESTED for this key by: ${names.join('; ')}`;
  }
  const notes = [
    ...check.revoked.map(
      (r) =>
        `revoked by ${r.attestor.name} at height ${r.revocationHeight}, in effect from ` +
        `${new Date(r.effectiveFromMs).toISOString().slice(0, 19)}Z`,
    ),
    ...(check.unknown.length > 0 ? [`could not check ${check.unknown.map((a) => a.name).join(', ')}`] : []),
  ];
  return `${callsign} is NOT attested for this key by anyone you trust${notes.length > 0 ? ` (${notes.join('; ')})` : ''}`;
}
