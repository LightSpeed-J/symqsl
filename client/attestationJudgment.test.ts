import { describe, expect, it } from 'vitest';
import type { VerifiedAttestation, VerifiedRevocation } from './attestationBuilder.js';
import { judgeAttestation, type TrustedAttestor } from './attestationJudgment.js';

const A = 'A'.repeat(64);
const B = 'B'.repeat(64);
const STATION = 'C'.repeat(64);
const DAY = 86_400_000;
const T0 = Date.parse('2027-01-01T00:00:00Z');

const trustedA: TrustedAttestor = { publicKey: A, name: 'Club A' };
const attestation = (overrides: Partial<VerifiedAttestation> = {}): VerifiedAttestation => ({
  attestorPublicKey: A,
  stationPublicKey: STATION,
  attestation: {
    network: 'testnet',
    callsign: 'JA1ABC',
    method: 'license-document',
    validUntil: '2027-12-31T23:59:59Z',
  },
  height: 100n,
  timestampMs: BigInt(T0),
  ...overrides,
});
const revocation = (effectiveFrom: string, timestampMs: number, height = 200n): VerifiedRevocation => ({
  attestorPublicKey: A,
  revocation: { network: 'testnet', callsign: 'JA1ABC', effectiveFrom },
  height,
  timestampMs: BigInt(timestampMs),
});
const judge = (overrides: Partial<Parameters<typeof judgeAttestation>[0]> = {}) =>
  judgeAttestation({
    stationPublicKey: STATION,
    callsign: 'JA1ABC',
    at: { timeMs: T0 + 10 * DAY },
    trusted: [trustedA],
    attestations: [attestation()],
    revocations: [],
    revocationsComplete: true,
    ...overrides,
  });

describe('judgeAttestation (design study §3.5, TODO-023)', () => {
  it('attests when a trusted attestor attested this key and callsign', () => {
    expect(judge().attestedBy.map((by) => by.attestor.name)).toEqual(['Club A']);
  });

  it('ignores untrusted attestors, other stations and other callsigns', () => {
    expect(judge({ trusted: [{ publicKey: B, name: 'B' }] }).attestedBy).toEqual([]);
    expect(judge({ stationPublicKey: B }).attestedBy).toEqual([]);
    expect(judge({ callsign: 'JA2XYZ' }).attestedBy).toEqual([]);
  });

  it('respects validUntil, the judged height and the attestor cutoff', () => {
    expect(judge({ at: { timeMs: Date.parse('2028-01-01T00:00:00Z') } }).attestedBy).toEqual([]);
    expect(judge({ at: { timeMs: T0, height: 99n } }).attestedBy).toEqual([]);
    expect(judge({ at: { timeMs: T0, height: 100n } }).attestedBy).toHaveLength(1);
    expect(judge({ trusted: [{ ...trustedA, cutoffHeight: 99n }] }).attestedBy).toEqual([]);
  });

  it('ignores an attestation confirmed after the moment judged at, whatever the reported height (TODO-064 (5))', () => {
    // A height the server may have misreported as earlier: the signed-deadline-bounded time decides too.
    expect(judge({ at: { timeMs: T0 - 1, height: 100n } }).attestedBy).toEqual([]);
    // Judged now (no height): a node clock ahead of ours must not hide a fresh attestation.
    expect(judge({ at: { timeMs: T0 - 1 } }).attestedBy).toHaveLength(1);
    expect(judge({ at: { timeMs: T0, height: 100n } }).attestedBy).toHaveLength(1);
  });

  it('is cancelled by a revocation in effect, but not by one taking effect later', () => {
    const now = T0 + 10 * DAY;
    const effective = judge({ revocations: [revocation('2027-01-05T00:00:00Z', now)] });
    expect(effective.attestedBy).toEqual([]);
    expect(effective.revoked).toHaveLength(1);
    expect(judge({ revocations: [revocation('2027-02-01T00:00:00Z', now)] }).attestedBy).toHaveLength(1);
  });

  it('caps backdating at 30 days before the revocation was confirmed', () => {
    // Confirmed 40 days after T0 but claiming effect from T0: it only reaches back to day 10.
    const late = revocation('2027-01-01T00:00:00Z', T0 + 40 * DAY);
    expect(judge({ at: { timeMs: T0 + 5 * DAY }, revocations: [late] }).attestedBy).toHaveLength(1);
    expect(judge({ at: { timeMs: T0 + 15 * DAY }, revocations: [late] }).attestedBy).toEqual([]);
  });

  it('lets a later attestation stand after a revocation of an earlier one (renewal)', () => {
    const renewal = attestation({ height: 300n, timestampMs: BigInt(T0 + 20 * DAY) });
    const old = revocation('2027-01-05T00:00:00Z', T0 + 5 * DAY, 200n);
    expect(
      judge({
        at: { timeMs: T0 + 25 * DAY },
        attestations: [attestation(), renewal],
        revocations: [old],
      }).attestedBy.map((by) => by.height),
    ).toEqual([300n]);
  });

  it('keeps the revocation when height and time disagree on which came first (fail safe)', () => {
    // Reported at a higher height, but its (deadline-bounded) time is before the revocation's.
    const misreported = attestation({ height: 300n, timestampMs: BigInt(T0) });
    const old = revocation('2027-01-05T00:00:00Z', T0 + 5 * DAY, 200n);
    expect(judge({ attestations: [misreported], revocations: [old] }).attestedBy).toEqual([]);
  });

  it("ignores revocations past the attestor's cutoff", () => {
    const trusted = [{ ...trustedA, cutoffHeight: 150n }];
    expect(
      judge({ trusted, revocations: [revocation('2027-01-02T00:00:00Z', T0 + DAY, 200n)] }).attestedBy,
    ).toHaveLength(1);
  });

  it('attests nothing at a time that is not a real instant', () => {
    expect(judge({ at: { timeMs: Number.NaN } }).attestedBy).toEqual([]);
  });

  it('attests nothing when the revocation search was incomplete (fail safe)', () => {
    expect(judge({ revocationsComplete: false }).attestedBy).toEqual([]);
  });
});
