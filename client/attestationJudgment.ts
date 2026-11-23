import { revocationEffectiveMs } from '../src/directory/attestation.js';
import type { VerifiedAttestation, VerifiedRevocation } from './attestationBuilder.js';

// "Attested" or not (TODO-023, design study docs/architecture/design-study-log-matching-and-directory.md
// §3.5), judged only from attestations and revocations whose signatures were checked locally
// (`verifyConfirmedAttestation`/`verifyConfirmedRevocation`), against the attestors the user chose to
// trust. Pure, so every condition is tested.

export interface TrustedAttestor {
  /** Uppercase hex. */
  publicKey: string;
  /** A display name the user chose. */
  name: string;
  /**
   * Attestations and revocations confirmed after this height are ignored — the user's way to cut
   * off an attestor whose key leaked (design study §3.4).
   */
  cutoffHeight?: bigint;
}

/** The moment a mapping is judged at: a confirmation (height and time), or now (no height bound). */
export interface JudgedAt {
  /** Unix ms. */
  timeMs: number;
  /** When given, only attestations confirmed at or before this height count. */
  height?: bigint;
}

export interface AttestedBy {
  attestor: TrustedAttestor;
  method: string;
  validUntil: string;
  height: bigint;
}

export interface Judgment {
  /** The trusted attestors that attest the mapping at that moment (empty: not attested). */
  attestedBy: AttestedBy[];
  /** Attestations that a revocation reaching back before their use now cancels (shown separately). */
  revoked: { attestor: TrustedAttestor; effectiveFromMs: number; revocationHeight: bigint }[];
}

/**
 * Whether `stationPublicKey` is attested as `callsign` at `at` (design study §3.5):
 *
 * 1. the attestor is trusted;
 * 2. the attestation was verified locally (the caller passes only verified ones);
 * 3. it was confirmed at or before `at.height` (when given) and the attestor's cutoff, its
 *    confirmation time is not after `at`'s time (when judging at a confirmation), and `at`'s time is
 *    not after its `validUntil`;
 * 4. no verified revocation from that attestor for that callsign, confirmed at or before the
 *    cutoff, took effect (with backdating capped at 30 days) at or before `at`'s time.
 *
 * `revocationsComplete` must be false when the revocation search failed or was truncated: then
 * nothing counts as attested (fail safe, design study §3.5 (4)).
 */
export function judgeAttestation(input: {
  stationPublicKey: string;
  callsign: string;
  at: JudgedAt;
  trusted: readonly TrustedAttestor[];
  attestations: readonly VerifiedAttestation[];
  revocations: readonly VerifiedRevocation[];
  revocationsComplete: boolean;
}): Judgment {
  const judgment: Judgment = { attestedBy: [], revoked: [] };
  // A time that is not a real instant (e.g. a server-reported timestamp out of range) would pass
  // both time comparisons below as false: never judge at one (fail safe).
  if (!input.revocationsComplete || !Number.isFinite(input.at.timeMs)) return judgment;
  const station = input.stationPublicKey.toUpperCase();
  for (const attestation of input.attestations) {
    const attestor = input.trusted.find((candidate) => candidate.publicKey === attestation.attestorPublicKey);
    if (attestor === undefined) continue;
    if (attestation.stationPublicKey !== station || attestation.attestation.callsign !== input.callsign) continue;
    if (attestor.cutoffHeight !== undefined && attestation.height > attestor.cutoffHeight) continue;
    if (input.at.height !== undefined && attestation.height > input.at.height) continue;
    // Heights are only the server's word, and an attestation's confirmation time is bounded by its
    // signed deadline: it must also not be confirmed after the moment judged at (TODO-064 (5)). This
    // guards against misreported heights only; the moment itself (a card's confirmation) is still
    // server-reported.
    // Only when judging at a confirmation: judged "now", a node clock slightly ahead of ours would
    // briefly hide a fresh attestation (qa-critic, TODO-064).
    if (input.at.height !== undefined && Number(attestation.timestampMs) > input.at.timeMs) continue;
    if (input.at.timeMs > Date.parse(attestation.attestation.validUntil)) continue;
    const revocation = input.revocations.find(
      (candidate) =>
        candidate.attestorPublicKey === attestor.publicKey &&
        candidate.revocation.callsign === input.callsign &&
        // A revocation cancels the attestations confirmed before it; a later one (e.g. a renewal
        // after a shortening revocation) stands on its own (design study §3.4, 2026-11-22).
        // Heights are only the server's word; the confirmation times are bounded by signed deadlines.
        // An attestation escapes a revocation only if both say it came later (fail safe).
        (candidate.height >= attestation.height || candidate.timestampMs >= attestation.timestampMs) &&
        (attestor.cutoffHeight === undefined || candidate.height <= attestor.cutoffHeight) &&
        revocationEffectiveMs(candidate.revocation, Number(candidate.timestampMs)) <= input.at.timeMs,
    );
    if (revocation) {
      judgment.revoked.push({
        attestor,
        effectiveFromMs: revocationEffectiveMs(revocation.revocation, Number(revocation.timestampMs)),
        revocationHeight: revocation.height,
      });
      continue;
    }
    judgment.attestedBy.push({
      attestor,
      method: attestation.attestation.method,
      validUntil: attestation.attestation.validUntil,
      height: attestation.height,
    });
  }
  return judgment;
}
