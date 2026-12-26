import { describe, expect, it } from 'vitest';
import {
  claimedLogMessageKind,
  decodeLogMessageStrict,
  encodeLogMessage,
  logMessageHash,
  type LogAck,
  type LogMessage,
  type LogRecord,
} from './message.js';

const record: LogRecord = {
  kind: 'record',
  fromCallsign: 'QA1ABC',
  toCallsign: 'QB2XYZ/P',
  qsoDateTimeUtc: '2026-12-01T12:34:56Z',
  band: '40m',
  mode: 'MFSK',
  submode: 'FT4',
  rstSent: '-05',
  rstReceived: '-12',
  comment: 'ありがとう',
};
const hash = 'AB'.repeat(32);
const ack: LogAck = { kind: 'ack', aggregate: hash, index: 24, messageHash: 'CD'.repeat(32) };

const raw = (json: string): Uint8Array => Buffer.concat([Buffer.from([0]), Buffer.from(json, 'utf8')]);
const jsonOf = (message: LogMessage): string => Buffer.from(encodeLogMessage(message).subarray(1)).toString('utf8');

describe('log messages (TODO-048)', () => {
  it('writes the fields in one fixed order, whatever order they are given in', () => {
    expect(jsonOf(record)).toBe(
      '{"type":"symqsl-log-v1","fromCallsign":"QA1ABC","toCallsign":"QB2XYZ/P",' +
        '"qsoDateTimeUtc":"2026-12-01T12:34:56Z","band":"40m","mode":"MFSK","submode":"FT4",' +
        '"rstSent":"-05","rstReceived":"-12","comment":"ありがとう"}',
    );
    const reversed = Object.fromEntries(Object.entries(record).reverse()) as unknown as LogRecord;
    expect(jsonOf(reversed)).toBe(jsonOf(record));
    expect(jsonOf(ack)).toBe(
      `{"type":"symqsl-ack-v1","aggregate":"${hash}","index":24,"messageHash":"${'CD'.repeat(32)}"}`,
    );
    expect(jsonOf({ kind: 'ack-revoke', aggregate: hash, index: 0 })).toBe(
      `{"type":"symqsl-ack-revoke-v1","aggregate":"${hash}","index":0}`,
    );
  });

  it.each<LogMessage>([record, ack, { kind: 'ack-revoke', aggregate: hash, index: 0 }])(
    'round-trips $kind',
    (value) => {
      const bytes = encodeLogMessage(value);
      expect(claimedLogMessageKind(bytes)).toBe(value.kind);
      expect(decodeLogMessageStrict(bytes)).toEqual(value);
    },
  );

  it.each<[string, Partial<Record<keyof LogRecord, unknown>>]>([
    ['a lower-case callsign', { fromCallsign: 'qa1abc' }],
    ['a callsign with a space', { toCallsign: 'QB2 XYZ' }],
    ['a time without seconds', { qsoDateTimeUtc: '2026-12-01T12:34Z' }],
    ['a time with an offset', { qsoDateTimeUtc: '2026-12-01T12:34:56+09:00' }],
    ['a date that does not exist', { qsoDateTimeUtc: '2026-02-30T12:34:56Z' }],
    ['a band not in ADIF', { band: '7MHz' }],
    ['a band in another case', { band: '40M' }],
    ['a submode given as the mode', { mode: 'FT4', submode: undefined }],
    ['a submode of another mode', { submode: 'USB' }],
    ['a submode that is not a string', { submode: ['FT4'] }],
    ['a missing report', { rstSent: undefined }],
    ['a blank report', { rstSent: ' ' }],
    ['a report that is not a string', { rstSent: 59 }],
    ['non-ASCII text outside the comment', { gridLocator: 'ＰＭ95' }],
    ['an empty comment', { comment: '' }],
    ['an empty locator', { gridLocator: '' }],
    ['half a surrogate pair', { comment: 'a\ud800' }],
    ['text as the frequency', { frequencyMhz: 'secret' }],
    ['an empty frequency', { frequencyMhz: '' }],
    ['text as the DXCC entity', { dxccEntity: 'Japan' }],
    ['text as a zone', { cqZone: '25a' }],
    ['a message over 1,024 bytes', { comment: 'x'.repeat(1000) }],
  ])('refuses %s when encoding and when decoding', (_name, change) => {
    const changed = { ...record, ...change } as LogRecord;
    expect(() => encodeLogMessage(changed)).toThrow();
    const { kind: _kind, ...fields } = changed;
    expect(() => decodeLogMessageStrict(raw(JSON.stringify({ type: 'symqsl-log-v1', ...fields })))).toThrow();
  });

  it.each<[string, Partial<Record<keyof LogAck, unknown>>]>([
    ['a lower-case hash', { aggregate: hash.toLowerCase() }],
    ['a short hash', { messageHash: 'CD' }],
    ['a hash in an array', { aggregate: [hash] }],
    ['an index above 24', { index: 25 }],
    ['a negative index', { index: -1 }],
    ['a fractional index', { index: 1.5 }],
    ['an index in a string', { index: '1' }],
    ['no index', { index: undefined }],
  ])('refuses an acknowledgement with %s', (_name, change) => {
    const changed = { ...ack, ...change } as LogAck;
    expect(() => encodeLogMessage(changed)).toThrow();
    const { kind: _kind, ...fields } = changed;
    expect(() => decodeLogMessageStrict(raw(JSON.stringify({ type: 'symqsl-ack-v1', ...fields })))).toThrow();
  });

  it('refuses any other bytes for the same content', () => {
    const json = jsonOf(ack);
    for (const other of [
      json.replace(',', ', '),
      `${json} `,
      json.replace('"index":24', '"index":24,"index":24'),
      json.replace('"index":24', '"index":24.0'),
      json.replace('"index":24', '"index":24,"extra":1'),
      json.replace('"index":24', '"index":24,"kind":"ack"'),
      json.replace('"index":24', '"index":24,"__proto__":{}'),
      json.replace('"index":24', '"\\u0069ndex":24'),
      `{"type":"symqsl-ack-v1","index":24,"aggregate":"${hash}","messageHash":"${ack.messageHash}"}`,
      json.slice(0, -1),
    ]) {
      expect(() => decodeLogMessageStrict(raw(other)), other).toThrow();
    }
    expect(() => decodeLogMessageStrict(raw(json))).not.toThrow();
  });

  it("refuses invalid UTF-8 and never quotes the sender's bytes", () => {
    const bytes = Buffer.from(encodeLogMessage(record));
    bytes[bytes.length - 3] = 0xff;
    expect(() => decodeLogMessageStrict(bytes)).toThrow('not valid JSON in UTF-8');
    const hostile = raw(jsonOf(record).replace('"comment"', '"EVIL-FIELD"'));
    expect(() => decodeLogMessageStrict(hostile)).toThrow(/^(?!.*EVIL)/);
  });

  it('tells log messages from ordinary transfers by their first field', () => {
    for (const other of [raw(''), new Uint8Array(), raw('hello'), raw('{"type":"symqsl-revoke-v1"}')]) {
      expect(claimedLogMessageKind(other)).toBeUndefined();
      expect(() => decodeLogMessageStrict(other)).toThrow('not a symqsl log message');
    }
    // Claimed but not valid: the caller must still look at it.
    expect(claimedLogMessageKind(raw('{"type":"symqsl-ack-revoke-v1",broken'))).toBe('ack-revoke');
    expect(claimedLogMessageKind(raw('{"type":"symqsl-ack-v1","x":1}'))).toBe('ack');
  });

  it('hashes the whole message with SHA3-256', () => {
    // SHA3-256 of the empty string (FIPS 202 test vector).
    expect(logMessageHash(new Uint8Array())).toBe('A7FFC6F8BF1ED76651C14756A061D662F580FF4DE43B49FA82D80A4B80F8434A');
    expect(logMessageHash(encodeLogMessage(record))).toMatch(/^[0-9A-F]{64}$/);
  });
});
