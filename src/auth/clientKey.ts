import { isIPv4, isIPv6 } from 'node:net';
import type { Request } from 'express';

/**
 * The key every per-source limit uses for a request: the client's IPv4 address, or the /64 prefix
 * of its IPv6 address. A single IPv6 host is usually given a whole /64 (2^64 addresses), so keying
 * on the full address would hand one client a fresh budget per address (security-critic, G6 review
 * 2026-11-15, round 2, Medium). IPv4-mapped IPv6 addresses (`::ffff:a.b.c.d`) count as IPv4.
 */
export function clientKey(req: Pick<Request, 'ip'>): string {
  return clientKeyForAddress(req.ip);
}

export function clientKeyForAddress(address: string | undefined): string {
  if (address === undefined || address === '') return 'unknown';
  const withoutZone = address.split('%')[0];
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(withoutZone);
  if (mapped && isIPv4(mapped[1])) return mapped[1];
  if (isIPv4(withoutZone)) return withoutZone;
  if (!isIPv6(withoutZone)) {
    // Not an address at all: only a caller-controlled X-Forwarded-For can get here, which means
    // TRUST_PROXY trusts more hops than exist (or the port is reachable around the proxy).
    warnOnce(`[rate-limit] client address "${withoutZone.slice(0, 64)}" is not an IP address; check TRUST_PROXY`);
    return withoutZone;
  }
  const groups = expandIPv6(withoutZone);
  // Any spelling of an IPv4-mapped address (::ffff:0102:0304, 0:0:0:0:0:ffff:1.2.3.4) counts as IPv4.
  if (groups.slice(0, 6).join(':') === '0:0:0:0:0:ffff') {
    const [high, low] = groups.slice(6).map((group) => parseInt(group, 16));
    return [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');
  }
  return `${groups.slice(0, 4).join(':')}::/64`;
}

/**
 * The unit a server-wide budget's reserve is shared by (TODO-062): the IPv4 address (as
 * {@link clientKey}), or the /48 prefix of an IPv6 address. A /48 is the cheapest IPv6 allocation
 * to obtain (tunnel brokers hand them out), so all the /64s inside one count as one unit.
 */
export function reserveKey(req: Pick<Request, 'ip'>): string {
  const source = clientKey(req);
  if (!source.endsWith('::/64')) return source;
  return `${source.slice(0, -'::/64'.length).split(':').slice(0, 3).join(':')}::/48`;
}

let warned = false;
function warnOnce(message: string): void {
  if (warned) return;
  warned = true;
  console.warn(message);
}

/** The eight 16-bit groups of an IPv6 address (lowercase, no leading zeros), `::` expanded. */
function expandIPv6(address: string): string[] {
  let text = address.toLowerCase();
  // An embedded IPv4 tail (e.g. 64:ff9b::1.2.3.4) becomes two hex groups.
  const v4 = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (v4) {
    const [a, b, c, d] = v4[1].split('.').map(Number);
    text = `${text.slice(0, -v4[1].length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = text.includes('::') ? text.split('::') : [text, undefined];
  const headGroups = head === '' ? [] : head.split(':');
  const tailGroups = tail === undefined || tail === '' ? [] : tail.split(':');
  const zeros = tail === undefined ? [] : new Array<string>(8 - headGroups.length - tailGroups.length).fill('0');
  return [...headGroups, ...zeros, ...tailGroups].map((group) => parseInt(group, 16).toString(16));
}
