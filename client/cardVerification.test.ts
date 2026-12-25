import { describe, expect, it } from 'vitest';
import { encodeQslMessage } from '../src/qsl/message.js';
import type { QslCardData } from '../src/qsl/types.js';
import {
  assertUsableQsoDateTime,
  cardVerificationNotes,
  checkServerUrl,
  plainHttpServerWarning,
  remoteServerReportNote,
  strictCardData,
  utcInstantMs,
} from './cardVerification.js';

const DATA: QslCardData = {
  fromCallsign: 'QA1ABC',
  toCallsign: 'QA2XYZ',
  qsoDateTimeUtc: '2027-01-01T10:00:00Z',
  band: '7MHz',
  mode: 'CW',
  rstSent: '599',
  rstReceived: '599',
};
const hexOf = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex').toUpperCase();
const DAY = 86_400_000;
const problemOf = (result: ReturnType<typeof strictCardData>) => ('problem' in result ? result.problem : '');
const QSO = Date.parse(DATA.qsoDateTimeUtc);

describe('strictCardData (TODO-064 (1))', () => {
  it('accepts a card whose bytes pass the strict rules and match the decoded data', () => {
    expect(strictCardData({ data: DATA, messageHex: hexOf(encodeQslMessage(DATA)) })).toEqual({ data: DATA });
  });

  it('refuses a missing or malformed messageHex', () => {
    expect(problemOf(strictCardData({ data: DATA }))).toContain('messageHex');
    expect(problemOf(strictCardData({ data: DATA, messageHex: '00ZZ' }))).toContain('malformed');
  });

  it('refuses a message that only a lenient reading accepts (a duplicated field)', () => {
    const json = JSON.stringify(DATA).replace('"band":"7MHz"', '"band":"14MHz","band":"7MHz"');
    const messageHex = '00' + Buffer.from(json).toString('hex');
    expect(problemOf(strictCardData({ data: DATA, messageHex }))).toContain('strict rules');
  });

  it('refuses decoded data that differs from the bytes', () => {
    const messageHex = hexOf(encodeQslMessage(DATA));
    expect(problemOf(strictCardData({ data: { ...DATA, band: '14MHz' }, messageHex }))).toContain('differs');
  });
});

describe('cardVerificationNotes (TODO-064 (2)–(4))', () => {
  it('has nothing to say about a plain card confirmed soon after the QSO', () => {
    expect(cardVerificationNotes(DATA, QSO + DAY)).toEqual([]);
  });

  it('says when the confirmation time is unknown, and still compares the QSO with the signed deadline', () => {
    const unknown = expect.stringContaining('no usable confirmation time') as string;
    expect(cardVerificationNotes(DATA, undefined)).toEqual([unknown]);
    expect(cardVerificationNotes(DATA, undefined, QSO)).toEqual([unknown]);
    expect(cardVerificationNotes(DATA, undefined, QSO - 1)).toEqual([
      unknown,
      expect.stringContaining('after the deadline both accounts signed'),
    ]);
  });

  it('warns about a QSO after the confirmation, and notes one long before it', () => {
    expect(cardVerificationNotes(DATA, QSO - 1)).toEqual([expect.stringContaining('after the card was confirmed')]);
    expect(cardVerificationNotes(DATA, QSO + 30 * DAY)).toEqual([]);
    expect(cardVerificationNotes(DATA, QSO + 31 * DAY)).toEqual([expect.stringContaining('31 days after the QSO')]);
  });

  it('warns about a QSO time that is not a UTC date and time', () => {
    expect(cardVerificationNotes({ ...DATA, qsoDateTimeUtc: 'yesterday' }, QSO)).toEqual([
      expect.stringContaining('not a UTC date and time'),
    ]);
    expect(cardVerificationNotes({ ...DATA, qsoDateTimeUtc: '2027-01-01T10:00:00.5Z' }, QSO + DAY)).toEqual([]);
  });

  it('warns about dates and times that do not exist, which Date.parse would roll over', () => {
    expect(utcInstantMs('0050-01-01T00:00Z')).toBe(Date.parse('0050-01-01T00:00Z'));
    for (const qsoDateTimeUtc of [
      '2027-02-30T10:00:00Z',
      '2027-02-29T10:00Z',
      '2027-01-01T24:00:00Z',
      '2027-01-01T10:60Z',
    ]) {
      expect(cardVerificationNotes({ ...DATA, qsoDateTimeUtc }, QSO)).toEqual([
        expect.stringContaining('not a UTC date and time'),
      ]);
    }
    expect(
      cardVerificationNotes({ ...DATA, qsoDateTimeUtc: '2028-02-29T10:00Z' }, Date.parse('2028-03-01T00:00Z')),
    ).toEqual([]);
  });

  it('notes prefixes and suffixes, and callsigns without a single base', () => {
    expect(cardVerificationNotes({ ...DATA, fromCallsign: '3Y0X/QA1ABC' }, QSO)).toEqual([
      expect.stringContaining('only the base callsign QA1ABC can be attested'),
    ]);
    expect(cardVerificationNotes({ ...DATA, toCallsign: 'QA2XYZ/QA3XYZ' }, QSO)).toEqual([
      expect.stringContaining('no single base callsign'),
    ]);
  });

  it('takes a lowercase callsign for what it is, not a prefix or suffix', () => {
    expect(cardVerificationNotes({ ...DATA, fromCallsign: 'qa1abc' }, QSO)).toEqual([]);
  });

  it('warns when both sides have the same base callsign', () => {
    const notes = cardVerificationNotes({ ...DATA, toCallsign: 'QA1ABC/P' }, undefined);
    expect(notes).toContainEqual(expect.stringContaining('both callsigns have the base callsign QA1ABC'));
  });
});

describe('assertUsableQsoDateTime (create refuses before signing, QA 2026-11-27)', () => {
  it('refuses a QSO still to come, allowing for clocks that differ by a few minutes', () => {
    expect(() => assertUsableQsoDateTime(DATA, QSO - 5 * 60_000)).not.toThrow();
    expect(() => assertUsableQsoDateTime(DATA, QSO - 5 * 60_000 - 1)).toThrow(/in the future.*UTC/);
    expect(() => assertUsableQsoDateTime(DATA, QSO + 365 * DAY)).not.toThrow();
  });

  it('accepts a UTC date and time that exists, with or without seconds or a fraction', () => {
    for (const qsoDateTimeUtc of ['2027-01-01T10:00:00Z', '2027-01-01T10:00Z', '2027-01-01T10:00:00.5Z']) {
      expect(() => assertUsableQsoDateTime({ ...DATA, qsoDateTimeUtc }, QSO)).not.toThrow();
    }
  });

  it('refuses local time, a space instead of T, and dates that do not exist — what get would flag', () => {
    for (const qsoDateTimeUtc of [
      '2026-11-15T19:00:00+09:00',
      '2026-11-15 10:00',
      '2026-11-15T10:00:00',
      '2027-02-30T10:00:00Z',
      'yesterday',
    ]) {
      expect(() => assertUsableQsoDateTime({ ...DATA, qsoDateTimeUtc }, QSO)).toThrow(/not a UTC date and time/);
      expect(cardVerificationNotes({ ...DATA, qsoDateTimeUtc }, QSO)).toEqual([
        expect.stringContaining('not a UTC date and time'),
      ]);
    }
  });
});

describe('checkServerUrl (TODO-089)', () => {
  it('passes the warning through on testnet and refuses it on mainnet', () => {
    expect(checkServerUrl('http://symqsl.example.org', 'testnet')).toMatch(/^WARNING: /);
    expect(() => checkServerUrl('http://symqsl.example.org', 'mainnet')).toThrow(
      'On mainnet, symqsl does not talk to a server on another machine over plain http',
    );
  });

  it('accepts https and this machine on either network', () => {
    for (const network of ['testnet', 'mainnet'] as const) {
      expect(checkServerUrl('https://symqsl.example.org', network)).toBeUndefined();
      expect(checkServerUrl('http://localhost:3000', network)).toBeUndefined();
    }
  });

  it('refuses an address that is not http(s) with a host', () => {
    for (const bad of ['http:', 'http://', 'localhost:3000', 'ftp://symqsl.example.org', 'file:///tmp/x', '']) {
      expect(() => checkServerUrl(bad, 'testnet')).toThrow(/The server address/);
    }
  });
});

describe('plainHttpServerWarning (TODO-089)', () => {
  it('warns for plain http to a host not on this machine', () => {
    for (const url of [
      'http://symqsl.example.org',
      'http://192.168.1.10:3000',
      'http://[2001:db8::1]:3000/',
      'HTTP://Example.org',
    ]) {
      expect(plainHttpServerWarning(url)).toMatch(
        /^WARNING: the server ".+" is reached over plain http and is not on this machine/,
      );
    }
  });

  it('names only the origin, escaped', () => {
    expect(plainHttpServerWarning('http://user:secret@symqsl.example.org:8080/path?q=1')).toContain(
      '"http://symqsl.example.org:8080"',
    );
    expect(plainHttpServerWarning('http://user:secret@symqsl.example.org/')).not.toContain('secret');
  });

  it('says nothing for https, this machine, or an unparsable URL', () => {
    for (const url of [
      'https://symqsl.example.org',
      'http://localhost:3000',
      'http://LOCALHOST.:3000',
      'http://127.0.0.1:3000',
      'http://127.8.9.10',
      'http://[::1]:3000',
      'not a url',
    ]) {
      expect(plainHttpServerWarning(url)).toBeUndefined();
    }
  });

  it('treats look-alikes of this machine as other machines', () => {
    for (const url of ['http://127.0.0.1.example.org', 'http://localhost.example.org', 'http://app.localhost']) {
      expect(plainHttpServerWarning(url)).toBeDefined();
    }
  });
});

describe('remoteServerReportNote (TODO-072)', () => {
  it('adds nothing for a server on this machine', () => {
    for (const url of [
      'http://localhost:3000',
      'http://127.0.0.1:3000',
      'http://[::1]:3000',
      'http://localhost.:3000',
    ]) {
      expect(remoteServerReportNote(url)).toBeUndefined();
    }
  });

  it("says what is still the server's report for any other server, or an unparsable URL", () => {
    for (const url of [
      'https://symqsl.example.org',
      'http://192.168.1.5:3000',
      'http://localhost.example.org',
      'http://api.localhost',
      'nope',
    ]) {
      expect(remoteServerReportNote(url)).toMatch(
        /^This server is not on this machine: .* \(verification procedure §3\.1\) or directly with a node or a block explorer \(§3\.2\)\.$/,
      );
    }
  });
});
