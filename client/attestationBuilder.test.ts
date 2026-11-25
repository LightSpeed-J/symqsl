import { PublicKey } from 'symbol-sdk';
import { describe, expect, it } from 'vitest';
import { attestationKey } from '../src/directory/attestation.js';
import {
  aggregateCosignatures,
  embeddedTransactions,
  parseTransactionPayload,
  topLevelTransfer,
  verifyCosignature,
} from '../src/symbol/transactionPayload.js';
import {
  buildAttestationRequest,
  buildRevocationTransfer,
  checkAttestationRequest,
  cosignAttestation,
  parseAttestationRequest,
  type AttestationRequest,
} from './attestationBuilder.js';
import { verifyConfirmedAttestation, verifyConfirmedRevocation } from './attestationVerify.js';
import { getFacade } from './facade.js';
import { accountFromPrivateKey } from './transactionBuilder.js';

const facade = getFacade('testnet');
const attestor = accountFromPrivateKey(facade, '3'.repeat(64));
const station = accountFromPrivateKey(facade, '4'.repeat(64));
const other = accountFromPrivateKey(facade, '5'.repeat(64));

function request(overrides: Partial<AttestationRequest> = {}): AttestationRequest {
  return {
    ...buildAttestationRequest({
      facade,
      network: 'testnet',
      attestorKeyPair: attestor.keyPair,
      stationPublicKeyHex: station.keyPair.publicKey.toString(),
      callsign: 'ja1abc',
      method: 'license-document',
      validUntil: '2027-11-14T23:59:59Z',
      feeMultiplier: 100n,
    }),
    ...overrides,
  };
}

describe('attestation requests (TODO-023)', () => {
  it('round-trips through the request file, and the station can check and cosign it', () => {
    const parsed = parseAttestationRequest(JSON.stringify(request()));
    expect(parsed.callsign).toBe('JA1ABC');
    const checked = checkAttestationRequest({
      facade,
      network: 'testnet',
      stationPublicKey: station.keyPair.publicKey,
      request: parsed,
    });
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    const payload = (JSON.parse(cosignAttestation(facade, checked, station.keyPair)) as { payload: string }).payload;
    // What the server parses: one metadata entry from the attestor to the station, one valid cosignature.
    const parsedPayload = parseTransactionPayload(payload);
    const [metadata] = embeddedTransactions(parsedPayload, { allowCosignatures: true });
    expect(metadata.kind).toBe('accountMetadata');
    if (metadata.kind !== 'accountMetadata') return;
    expect(metadata.signerPublicKey).toBe(attestor.keyPair.publicKey.toString());
    expect(metadata.scopedMetadataKey).toBe(attestationKey('JA1ABC', '2027-11-14T23:59:59Z'));
    const cosignatures = aggregateCosignatures(parsedPayload);
    expect(cosignatures).toHaveLength(1);
    expect(cosignatures[0].signerPublicKey).toBe(station.keyPair.publicKey.toString());
    expect(verifyCosignature(cosignatures[0], checked.hash)).toBe(true);
  });

  it('refuses a request for another account, another network, or with doctored fields', () => {
    const base = { facade, network: 'testnet' as const, request: request() };
    expect(checkAttestationRequest({ ...base, stationPublicKey: other.keyPair.publicKey }).ok).toBe(false);
    expect(
      checkAttestationRequest({ ...base, network: 'mainnet', stationPublicKey: station.keyPair.publicKey }).ok,
    ).toBe(false);
    for (const doctored of [
      { method: 'in-person' },
      { validUntil: '2028-11-14T23:59:59Z' },
      { fee: '1' },
      { hash: 'AB'.repeat(32) },
      { attestorPublicKey: other.keyPair.publicKey.toString() },
    ]) {
      expect(
        checkAttestationRequest({ ...base, request: request(doctored), stationPublicKey: station.keyPair.publicKey })
          .ok,
      ).toBe(false);
    }
  });

  it('refuses a file that is not an attestation request', () => {
    expect(() => parseAttestationRequest('{"format":"x"}')).toThrow('not a symqsl-attestation-request-v1');
    expect(() => parseAttestationRequest('nope')).toThrow('not valid JSON');
  });

  it('refuses to let an attestor attest itself', () => {
    expect(() =>
      buildAttestationRequest({
        facade,
        network: 'testnet',
        attestorKeyPair: attestor.keyPair,
        stationPublicKeyHex: attestor.keyPair.publicKey.toString(),
        callsign: 'JA1ABC',
        method: 'x',
        validUntil: '2027-11-14T23:59:59Z',
        feeMultiplier: 100n,
      }),
    ).toThrow('its own account');
  });
});

describe('verifying confirmed attestations and revocations', () => {
  const req = request();
  const checked = checkAttestationRequest({
    facade,
    network: 'testnet',
    stationPublicKey: station.keyPair.publicKey,
    request: req,
  });
  if (!checked.ok) throw new Error('setup');
  const payload = (JSON.parse(cosignAttestation(facade, checked, station.keyPair)) as { payload: string }).payload;
  const [cosignature] = aggregateCosignatures(parseTransactionPayload(payload));
  const fields = {
    hash: checked.hash,
    height: '100',
    timestamp: facade.now().timestamp.toString(),
    signerPublicKey: req.attestorPublicKey,
    signature: req.signature,
    maxFee: req.fee,
    deadline: req.deadline,
    cosignatures: [
      {
        version: cosignature.version.toString(),
        signerPublicKey: cosignature.signerPublicKey,
        signature: cosignature.signature.toString('hex').toUpperCase(),
      },
    ],
    value: Buffer.from(
      new TextEncoder().encode(
        '\u0000{"type":"symqsl-attestation-v1","network":"testnet","callsign":"JA1ABC","method":"license-document","validUntil":"2027-11-14T23:59:59Z"}',
      ),
    ).toString('hex'),
  };

  it('accepts a genuine attestation and names both parties', () => {
    expect(verifyConfirmedAttestation(facade, 'testnet', fields)).toMatchObject({
      attestorPublicKey: attestor.keyPair.publicKey.toString(),
      stationPublicKey: station.keyPair.publicKey.toString(),
      height: 100n,
    });
  });

  it('refuses a confirmation time outside what the signed deadline allows', () => {
    expect(
      verifyConfirmedAttestation(facade, 'testnet', { ...fields, timestamp: (BigInt(req.deadline) + 1n).toString() }),
    ).toBeUndefined();
    expect(
      verifyConfirmedAttestation(facade, 'testnet', {
        ...fields,
        timestamp: (BigInt(req.deadline) - 3n * 86_400_000n).toString(),
      }),
    ).toBeUndefined();
  });

  it('refuses one with a doctored value, a missing or foreign cosignature, or for another network', () => {
    expect(verifyConfirmedAttestation(facade, 'mainnet', fields)).toBeUndefined();
    expect(verifyConfirmedAttestation(facade, 'testnet', { ...fields, cosignatures: [] })).toBeUndefined();
    const forged = { ...fields.cosignatures[0], signerPublicKey: other.keyPair.publicKey.toString() };
    expect(verifyConfirmedAttestation(facade, 'testnet', { ...fields, cosignatures: [forged] })).toBeUndefined();
    const longer = fields.value.replace('7d', '207d'); // whitespace before the closing brace
    expect(verifyConfirmedAttestation(facade, 'testnet', { ...fields, value: longer })).toBeUndefined();
  });

  it('accepts a genuine revocation and refuses a doctored one', () => {
    const built = buildRevocationTransfer({
      facade,
      attestorKeyPair: attestor.keyPair,
      stationPublicKeyHex: station.keyPair.publicKey.toString(),
      revocation: { network: 'testnet', callsign: 'JA1ABC', effectiveFrom: '2027-01-01T00:00:00Z' },
      feeMultiplier: 100n,
    });
    const parsed = parseTransactionPayload((JSON.parse(built.payloadJson) as { payload: string }).payload);
    const transfer = topLevelTransfer(parsed);
    const revocationFields = {
      hash: built.hash,
      height: '200',
      timestamp: facade.now().timestamp.toString(),
      signerPublicKey: parsed.signerPublicKey,
      signature: parsed.signature.toString('hex'),
      maxFee: parsed.fee.toString(),
      deadline: parsed.deadline.toString(),
      message: transfer.message.toString('hex'),
    };
    const stationKey = new PublicKey(station.keyPair.publicKey.bytes);
    expect(verifyConfirmedRevocation(facade, 'testnet', stationKey, revocationFields)?.revocation.callsign).toBe(
      'JA1ABC',
    );
    expect(verifyConfirmedRevocation(facade, 'testnet', other.keyPair.publicKey, revocationFields)).toBeUndefined(); // addressed to someone else
    expect(
      verifyConfirmedRevocation(facade, 'testnet', stationKey, { ...revocationFields, maxFee: '1' }),
    ).toBeUndefined();
  });
});
