import { describe, expect, it } from 'vitest';
import type { AdifRecord } from './adif.js';
import { parseAdifRecords } from './adif.js';
import { MAX_LOG_FILE_RECORDS, readLogFile, sameQsoKey } from './logNormalize.js';

const nowMs = Date.parse('2026-12-26T00:00:00Z');
const adif = (change: Record<string, string> = {}): AdifRecord => ({
  STATION_CALLSIGN: 'qa1abc',
  CALL: 'qb2xyz/p',
  QSO_DATE: '20261201',
  TIME_ON: '1234',
  BAND: '40M',
  MODE: 'FT4',
  RST_SENT: '-05',
  RST_RCVD: '-12',
  ...change,
});

describe('log file normalization (TODO-048)', () => {
  it('reduces what logging programs write differently to one record', () => {
    const variants = [
      adif(),
      adif({ MODE: 'MFSK', SUBMODE: 'FT4', BAND: '40m', TIME_ON: '123400' }),
      adif({ BAND: '', FREQ: '7.0475', CALL: ' QB2XYZ/P ' }),
    ];
    const { rows, skipped } = readLogFile(variants, { nowMs });
    expect(skipped).toEqual([]);
    expect(rows.map(({ number }) => number)).toEqual([1, 2, 3]);
    expect(rows[0].record).toEqual({
      kind: 'record',
      fromCallsign: 'QA1ABC',
      toCallsign: 'QB2XYZ/P',
      qsoDateTimeUtc: '2026-12-01T12:34:00Z',
      band: '40m',
      mode: 'MFSK',
      submode: 'FT4',
      rstSent: '-05',
      rstReceived: '-12',
    });
    expect(new Set(rows.map(({ record }) => sameQsoKey(record))).size).toBe(1);
  });

  it('reports a bad record with its number and keeps the others', () => {
    const records = [
      adif({ MODE: 'PHONE' }),
      adif(),
      adif({ BAND: 'unknown' }),
      adif({ QSO_DATE: '20270101' }), // in the future
      adif({ CALL: '???' }),
      adif({ RST_SENT: '' }),
      adif({ STATION_CALLSIGN: '' }),
    ];
    const { rows, skipped } = readLogFile(records, { nowMs });
    expect(rows.map(({ number }) => number)).toEqual([2]);
    expect(skipped.map(({ number }) => number)).toEqual([1, 3, 4, 5, 6, 7]);
    expect(skipped.every(({ reason }) => reason !== '')).toBe(true);
  });

  it.each([
    [
      { BAND: '630m', FREQ: '.4742' },
      { band: '630m', frequencyMhz: '0.4742' },
    ],
    [
      { BAND: '', FREQ: '.4742' },
      { band: '630m', frequencyMhz: '0.4742' },
    ],
    [
      { BAND: '20m', FREQ: ' 14. ', MY_CQ_ZONE: ' 25' },
      { frequencyMhz: '14', cqZone: '25' },
    ],
    [{ FREQ: '0.000' }, { band: '40m', frequencyMhz: undefined }],
  ])('reads the numbers ADIF allows: %j', (change, expected) => {
    const [row] = readLogFile([adif(change)], { nowMs }).rows;
    expect({ ...row.record, frequencyMhz: row.record.frequencyMhz }).toMatchObject(expected);
  });

  it.each([
    [{ BAND: '10MHz' }, 'not a band'],
    [{ BAND: 'junk', FREQ: '7.04' }, 'not a band'],
    [{ BAND: '20m', FREQ: '7.04' }, 'contradict'],
    [{ BAND: '', FREQ: '' }, 'no BAND'],
    [{ FREQ: 'my secret' }, '"frequencyMhz" is not a number'],
    [{ CALL: 'qb2xy\u0131' }, 'base callsign of CALL'],
    [{ CALL: 'qb2\u00df' }, 'base callsign of CALL'],
    [{ STATION_CALLSIGN: 'qa1ab\u017f' }, 'base callsign of STATION_CALLSIGN'],
    [{ STATION_CALLSIGN: '' }, '--my-callsign'],
  ])('never guesses or repairs %j', (change, reason) => {
    const { rows, skipped } = readLogFile([adif(change)], { nowMs });
    expect(rows).toEqual([]);
    expect(skipped[0].reason).toContain(reason);
  });

  it('uses the given callsign only for records without one', () => {
    const { rows } = readLogFile([adif(), adif({ STATION_CALLSIGN: '' })], { nowMs, myCallsign: 'qc3def' });
    expect(rows.map(({ record }) => record.fromCallsign)).toEqual(['QA1ABC', 'QC3DEF']);
  });

  it('leaves out comments and the locator unless asked for', () => {
    const records = [adif({ COMMENT: 'private note', MY_GRIDSQUARE: 'PM95' })];
    const [plain] = readLogFile(records, { nowMs }).rows;
    expect(plain.record).not.toHaveProperty('comment');
    expect(plain.record).not.toHaveProperty('gridLocator');
    const [full] = readLogFile(records, { nowMs, includeComments: true, includeGridLocator: true }).rows;
    expect(full.record).toMatchObject({ comment: 'private note', gridLocator: 'PM95' });
  });

  it('skips a record whose message would be too long', () => {
    const { skipped } = readLogFile([adif({ COMMENT: 'x'.repeat(1000) })], { nowMs, includeComments: true });
    expect(skipped[0].reason).toContain('over the limit');
  });

  it('refuses a file with too many records', () => {
    const records = Array.from({ length: MAX_LOG_FILE_RECORDS + 1 }, () => adif());
    expect(() => readLogFile(records)).toThrow('split it');
  });

  it('is not confused by field names from the file', () => {
    const records = parseAdifRecords(
      '<EOH><__PROTO__:1>x<CONSTRUCTOR:1>y<STATION_CALLSIGN:6>QA1ABC<CALL:6>QB2XYZ<QSO_DATE:8>20261201' +
        '<TIME_ON:4>1234<BAND:3>20m<MODE:3>FT8<RST_SENT:2>-1<RST_RCVD:2>-2<EOR>',
    );
    expect(readLogFile(records, { nowMs }).rows[0].record).toMatchObject({ band: '20m', mode: 'FT8' });
  });
});
