import { PrivateKey } from 'symbol-sdk';
import { describe, expect, it } from 'vitest';
import { getFacade } from '../../client/facade.js';
import { normalizeAddressHex, publicKeyToAddressHex } from './address.js';

describe('publicKeyToAddressHex', () => {
  it('matches symbol-sdk for several keys', () => {
    const facade = getFacade();
    for (const seed of ['1', '2', 'a', 'f']) {
      const keyPair = new facade.static.KeyPair(new PrivateKey(seed.repeat(64)));
      const sdkAddress = facade.network.publicKeyToAddress(keyPair.publicKey) as { bytes: Uint8Array };
      expect(publicKeyToAddressHex(keyPair.publicKey.toString(), sdkAddress.bytes[0])).toBe(
        Buffer.from(sdkAddress.bytes).toString('hex').toUpperCase(),
      );
    }
  });
});

describe('normalizeAddressHex', () => {
  it('accepts raw hex and the base32 form (with or without hyphens) of the same address', () => {
    const facade = getFacade();
    const keyPair = new facade.static.KeyPair(new PrivateKey('3'.repeat(64)));
    const address = facade.network.publicKeyToAddress(keyPair.publicKey) as { bytes: Uint8Array; toString(): string };
    const hex = Buffer.from(address.bytes).toString('hex').toUpperCase();
    const base32 = address.toString();
    expect(base32).toHaveLength(39);
    expect(normalizeAddressHex(hex.toLowerCase())).toBe(hex);
    expect(normalizeAddressHex(base32)).toBe(hex);
    expect(normalizeAddressHex(base32.replace(/(.{6})/g, '$1-'))).toBe(hex);
  });

  it('rejects anything else', () => {
    expect(normalizeAddressHex(undefined)).toBeUndefined();
    expect(normalizeAddressHex('')).toBeUndefined();
    expect(normalizeAddressHex('0'.repeat(47))).toBeUndefined();
    expect(normalizeAddressHex('1'.repeat(39))).toBeUndefined();
  });
});
