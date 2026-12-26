import { baseCallsign } from '../src/directory/callsign.js';
import { isAdifBand, normalizeAdifMode } from '../src/log/adifValues.js';
import { encodeLogMessage, type LogRecord } from '../src/log/message.js';
import { adifBandForFrequency, qslCardDataFromAdifRecord, type AdifRecord } from './adif.js';
import { assertUsableQsoDateTime } from './cardVerification.js';
import { quoted } from './displaySafe.js';

// From a station's own ADIF log to canonical log records (TODO-048, design study
// docs/architecture/design-study-log-records.md §3.3). The same rows feed `log publish` and the
// matching in `log confirm`, so both sides reduce a QSO to the same values.

/** More records than this in one file are refused; the user splits the file. */
export const MAX_LOG_FILE_RECORDS = 10_000;

export interface LogFileRow {
  /** Position in the file, from 1. */
  number: number;
  record: LogRecord;
}

export interface LogFile {
  rows: LogFileRow[];
  /** Records left out, with why; one bad record never stops the others. */
  skipped: { number: number; reason: string }[];
}

export interface LogFileOptions {
  /** For records without `STATION_CALLSIGN`. */
  myCallsign?: string;
  /** Comments are often private notes, and the locator can show where someone lives (decision E3). */
  includeComments?: boolean;
  includeGridLocator?: boolean;
  /** For tests. */
  nowMs?: number;
}

/** An ADIF Number (which may read ".4742" or "14.") as the format writes it; other text stays as it is. */
function adifNumber(text: string): string {
  const match = /^(\d*)(?:\.(\d*))?$/.exec(text.trim());
  if (match === null || text.trim() === '.') return text;
  const [, whole, fraction] = match as unknown as [string, string, string | undefined];
  if (whole === '' && !fraction) return '';
  return `${whole === '' ? '0' : whole}${fraction ? `.${fraction}` : ''}`;
}

const NUMBER_FIELDS = ['FREQ', 'MY_DXCC', 'MY_CQ_ZONE', 'MY_ITU_ZONE'] as const;

/**
 * `BAND` as ADIF writes it. `FREQ` only fills in for a missing `BAND`: a value that is not in ADIF is
 * not guessed at, and two that contradict each other leave open which one is wrong.
 */
function logBand(adif: AdifRecord): string {
  const logged = (adif.BAND ?? '').trim().toLowerCase();
  const byFrequency = adifBandForFrequency(adif.FREQ);
  if (logged === '') {
    if (byFrequency === undefined) throw new Error('there is no BAND, and FREQ gives no ADIF band');
    return byFrequency;
  }
  if (!isAdifBand(logged)) throw new Error(`BAND ${quoted(adif.BAND)} is not a band of the ADIF specification`);
  if (byFrequency !== undefined && byFrequency !== logged) {
    throw new Error(`BAND ${logged} and FREQ (${byFrequency}) contradict each other`);
  }
  return logged;
}

/** Refused rather than case-mapped, as in `canonicalCallsign`: upper-casing can turn a look-alike into a letter. */
function logCallsign(name: string, text: string): string {
  const callsign = /^[\x20-\x7e]*$/.test(text) ? text.trim().toUpperCase() : '';
  if (baseCallsign(callsign) === undefined) throw new Error(`the base callsign of ${name} cannot be determined`);
  return callsign;
}

function logRecordFromAdif(adif: AdifRecord, options: LogFileOptions): LogRecord {
  if (!adif.STATION_CALLSIGN && !options.myCallsign) {
    throw new Error('there is no STATION_CALLSIGN; pass --my-callsign');
  }
  // Copied without a prototype, like the parsed record: a field name comes from the file.
  const cleaned = Object.assign(Object.create(null) as AdifRecord, adif);
  for (const field of NUMBER_FIELDS) if (adif[field]) cleaned[field] = adifNumber(adif[field]);
  // Some programs write 0 for a frequency they don't know.
  if (Number(cleaned.FREQ) === 0) cleaned.FREQ = '';
  cleaned.BAND = logBand(cleaned);
  const { gridLocator, comment, ...card } = qslCardDataFromAdifRecord(cleaned, { fromCallsign: options.myCallsign });
  assertUsableQsoDateTime(card, options.nowMs);
  const mode = normalizeAdifMode(card.mode, adif.SUBMODE);
  if (mode === undefined) throw new Error('MODE and SUBMODE are not values of the ADIF specification');
  const record: LogRecord = {
    kind: 'record',
    ...card,
    fromCallsign: logCallsign('STATION_CALLSIGN', card.fromCallsign),
    toCallsign: logCallsign('CALL', card.toCallsign),
    ...mode,
    ...(options.includeGridLocator === true && gridLocator !== undefined ? { gridLocator } : {}),
    ...(options.includeComments === true && comment !== undefined ? { comment } : {}),
  };
  // Every remaining rule of the format, so a row that passes can be recorded as it is.
  encodeLogMessage(record);
  return record;
}

/** Reduces the records of an ADIF file to canonical log records, leaving out those that cannot be. */
export function readLogFile(records: readonly AdifRecord[], options: LogFileOptions = {}): LogFile {
  if (records.length > MAX_LOG_FILE_RECORDS) {
    throw new Error(
      `the file holds ${records.length} records; split it into files of at most ${MAX_LOG_FILE_RECORDS} records`,
    );
  }
  const file: LogFile = { rows: [], skipped: [] };
  records.forEach((adif, position) => {
    const number = position + 1;
    try {
      file.rows.push({ number, record: logRecordFromAdif(adif, options) });
    } catch (error) {
      file.skipped.push({ number, reason: error instanceof Error ? error.message : 'unreadable' });
    }
  });
  return file;
}

/**
 * What makes two records of one sender to one recipient the same QSO (design study §5): callsigns,
 * time, band and mode. Reports and optional fields may differ, e.g. after a correction.
 */
export function sameQsoKey(record: LogRecord): string {
  const { fromCallsign, toCallsign, qsoDateTimeUtc, band, mode, submode } = record;
  return JSON.stringify([fromCallsign, toCallsign, qsoDateTimeUtc, band, mode, submode ?? null]);
}
