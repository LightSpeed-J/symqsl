import { describe, expect, it } from 'vitest';
import { metadataGenerateKey } from 'symbol-sdk/symbol';
import {
  attestationKey,
  canonicalUtcSeconds,
  decodeAttestationStrict,
  decodeRevocationStrict,
  encodeAttestation,
  encodeRevocation,
  MAX_REVOCATION_BACKDATE_MS,
  revocationEffectiveMs,
} from './attestation.js';

const attestation = {
  network: 'testnet' as const,
  callsign: 'JA1ABC',
  method: 'license-document',
  validUntil: '2027-11-14T23:59:59Z',
};
const raw = (json: string) => new Uint8Array([0, ...new TextEncoder().encode(json)]);

describe('attestation values (TODO-023)', () => {
  it('round-trips, with the fields in a fixed order', () => {
    const bytes = encodeAttestation(attestation);
    expect(new TextDecoder().decode(bytes.subarray(1))).toBe(
      '{"type":"symqsl-attestation-v1","network":"testnet","callsign":"JA1ABC","method":"license-document","validUntil":"2027-11-14T23:59:59Z"}',
    );
    expect(decodeAttestationStrict(bytes)).toEqual(attestation);
  });

  it('refuses unknown fields, other orders, whitespace, bad times and non-canonical callsigns', () => {
    const json = new TextDecoder().decode(encodeAttestation(attestation).subarray(1));
    expect(() => decodeAttestationStrict(raw(json.replace('}', ',"extra":"x"}')))).toThrow('canonical');
    expect(() => decodeAttestationStrict(raw(json.replace(',', ', ')))).toThrow('canonical');
    expect(() => decodeAttestationStrict(raw(json.replace('23:59:59Z', '23:59:59.000Z')))).toThrow('RFC 3339');
    expect(() => decodeAttestationStrict(raw(json.replace('JA1ABC', 'ja1abc')))).toThrow('canonical');
    expect(() => decodeAttestationStrict(raw(json.replace('2027-11-14', '2027-02-30')))).toThrow('RFC 3339');
    expect(() => decodeAttestationStrict(raw('not json\nFAKE'))).toThrow('attestation is not valid JSON');
    expect(() => encodeAttestation({ ...attestation, method: '' })).toThrow('method');
    expect(() => encodeAttestation({ ...attestation, method: 'x‮' })).toThrow('method');
  });

  it("derives the key like symbol-sdk's metadataGenerateKey", () => {
    expect(attestationKey('JA1ABC', '2027-11-14T23:59:59Z')).toBe(
      metadataGenerateKey('symqsl/attestation/v1:JA1ABC:2027-11-14T23:59:59Z'),
    );
    expect(attestationKey('JA1ABC', '2027-11-14T23:59:59Z')).not.toBe(attestationKey('JA1ABC', '2028-11-14T23:59:59Z'));
  });

  it('accepts only canonical UTC seconds', () => {
    expect(canonicalUtcSeconds('2027-01-01T00:00:00Z', 'x')).toBe('2027-01-01T00:00:00Z');
    expect(() => canonicalUtcSeconds('2027-01-01T00:00:00+09:00', 'x')).toThrow();
  });
});

describe('revocations (TODO-023)', () => {
  const revocation = { network: 'testnet' as const, callsign: 'JA1ABC', effectiveFrom: '2027-01-01T00:00:00Z' };

  it('round-trips and refuses other forms', () => {
    const bytes = encodeRevocation(revocation);
    expect(decodeRevocationStrict(bytes)).toEqual(revocation);
    expect(() => decodeAttestationStrict(bytes)).toThrow('unknown type');
  });

  it('never reaches back more than 30 days before its confirmation', () => {
    const confirmedAt = Date.parse('2027-06-01T00:00:00Z');
    expect(revocationEffectiveMs(revocation, confirmedAt)).toBe(confirmedAt - MAX_REVOCATION_BACKDATE_MS);
    const recent = { ...revocation, effectiveFrom: '2027-05-20T00:00:00Z' };
    expect(revocationEffectiveMs(recent, confirmedAt)).toBe(Date.parse('2027-05-20T00:00:00Z'));
  });
});
