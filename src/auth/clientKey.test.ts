import { describe, expect, it } from 'vitest';
import { clientKeyForAddress } from './clientKey.js';

describe('clientKeyForAddress', () => {
  it('keeps an IPv4 address as it is', () => {
    expect(clientKeyForAddress('203.0.113.7')).toBe('203.0.113.7');
  });

  it('treats an IPv4-mapped IPv6 address as IPv4', () => {
    expect(clientKeyForAddress('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(clientKeyForAddress('::FFFF:203.0.113.7')).toBe('203.0.113.7');
    expect(clientKeyForAddress('0:0:0:0:0:ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(clientKeyForAddress('::ffff:cb00:7107')).toBe('203.0.113.7');
  });

  it('gives every address in one IPv6 /64 the same key', () => {
    const key = clientKeyForAddress('2001:db8:1:2::1');
    expect(key).toBe('2001:db8:1:2::/64');
    expect(clientKeyForAddress('2001:0db8:0001:0002:ffff:ffff:ffff:ffff')).toBe(key);
    expect(clientKeyForAddress('2001:db8:1:2:abcd::%eth0')).toBe(key);
  });

  it('gives different /64s different keys', () => {
    expect(clientKeyForAddress('2001:db8:1:3::1')).not.toBe(clientKeyForAddress('2001:db8:1:2::1'));
  });

  it('handles the loopback, the unspecified address and an embedded IPv4 tail', () => {
    expect(clientKeyForAddress('::1')).toBe('0:0:0:0::/64');
    expect(clientKeyForAddress('::')).toBe('0:0:0:0::/64');
    expect(clientKeyForAddress('64:ff9b::192.0.2.1')).toBe('64:ff9b:0:0::/64');
  });

  it('falls back to a fixed key when the address is unknown', () => {
    expect(clientKeyForAddress(undefined)).toBe('unknown');
    expect(clientKeyForAddress('')).toBe('unknown');
  });
});
