import type { QslCardData } from '../src/qsl/types.js';
import { quoted } from './displaySafe.js';

/** One ADIF record's fields, keyed by their (upper-cased) ADIF field name. */
export type AdifRecord = Record<string, string>;

// The length is optional because ADIF's `<EOR>`/`<EOH>` control tags carry no data (and no
// `:LENGTH`) — only genuine data fields like `<CALL:6>` do.
const TAG_PATTERN = /<([A-Za-z_][A-Za-z0-9_]*)(?::(\d+)(?::[A-Za-z]+)?)?>/y;

/**
 * Decodes a file the user gave `create` (`--adif-file` or `--qsl-data`) as UTF-8, refusing anything
 * that is not valid UTF-8 instead of silently replacing it with U+FFFD. Logging programs often
 * write ADIF in Shift_JIS; read leniently, a Japanese `COMMENT` would be garbled and signed into
 * a permanent record, and a garbled byte count would shift the following fields (qa-critic, G4
 * review 2026-11-15, High). A leading UTF-8 BOM is dropped.
 */
export function decodeUtf8Input(bytes: Uint8Array, what: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error(
      `${what} is not valid UTF-8 (Shift_JIS or another encoding?). Convert it to UTF-8 first, e.g. with your logging program's export settings or "iconv -f SHIFT_JIS -t UTF-8".`,
    );
  }
}

/**
 * Parses ADIF text into records. ADIF fields are `<NAME:LENGTH>VALUE` where `LENGTH` is a **byte**
 * count (per the ADIF spec), not a JS string length — those differ for any non-ASCII value (e.g. a
 * Japanese `COMMENT`), since JS strings are UTF-16. Slicing by character count in that case would
 * silently grab the wrong number of characters and corrupt everything after it, without
 * necessarily raising an error. To read `LENGTH` correctly this works on the raw UTF-8 bytes: it
 * scans a `latin1` decoding of those bytes (a 1-byte-to-1-char mapping, so string index == byte
 * index) to locate tags — safe because ADIF tag syntax itself is pure ASCII — then slices the
 * *original byte buffer* by that many bytes and decodes just that slice as UTF-8 to get the value.
 *
 * An optional header (any fields before the first `<EOH>`) is discarded; a file with no header at
 * all (starting directly with a QSO record) is also handled, since fields simply accumulate into
 * `current` either way.
 */
export function parseAdifRecords(adifText: string): AdifRecord[] {
  const buffer = Buffer.from(adifText, 'utf8');
  const byteView = buffer.toString('latin1');
  const records: AdifRecord[] = [];
  // Field names come straight from the input and could be `__proto__` (or any other name that
  // collides with `Object.prototype`); a plain `{}` would let such a field silently reinterpret
  // the record's prototype instead of storing a value. A null-prototype object rules that out
  // structurally rather than relying on every consumer to special-case the key.
  let current: AdifRecord = Object.create(null) as AdifRecord;
  let index = 0;

  while (index < byteView.length) {
    const tagStart = byteView.indexOf('<', index);
    if (tagStart === -1) break;

    TAG_PATTERN.lastIndex = tagStart;
    const match = TAG_PATTERN.exec(byteView);
    if (!match) {
      index = tagStart + 1;
      continue;
    }

    const name = match[1].toUpperCase();
    const length = match[2] === undefined ? 0 : Number(match[2]);
    const valueStart = TAG_PATTERN.lastIndex;
    const valueEnd = valueStart + length;
    if (valueEnd > buffer.length) {
      throw new Error(
        `Malformed ADIF: field <${match[1]}${match[2] !== undefined ? `:${length}` : ''}> declares a length that runs past the end of the input`,
      );
    }
    const value = buffer.subarray(valueStart, valueEnd).toString('utf8');
    index = valueEnd;

    if (name === 'EOR') {
      records.push(current);
      current = Object.create(null) as AdifRecord;
    } else if (name === 'EOH') {
      current = Object.create(null) as AdifRecord;
    } else {
      current[name] = value;
    }
  }

  return records;
}

const REQUIRED_ADIF_FIELDS = ['CALL', 'QSO_DATE', 'TIME_ON', 'BAND', 'MODE', 'RST_SENT', 'RST_RCVD'] as const;

function adifDateTimeToIso(qsoDate: string, timeOn: string): string {
  // ADIF: QSO_DATE is YYYYMMDD, TIME_ON is HHMM or HHMMSS (UTC). Anything else would slice into a
  // garbled time that gets signed (QA, 2026-11-27); whether the date exists is checked before signing.
  if (!/^\d{8}$/.test(qsoDate)) throw new Error(`QSO_DATE must be YYYYMMDD: ${quoted(qsoDate)}`);
  if (!/^\d{4}(?:\d{2})?$/.test(timeOn)) throw new Error(`TIME_ON must be HHMM or HHMMSS: ${quoted(timeOn)}`);
  const year = qsoDate.slice(0, 4);
  const month = qsoDate.slice(4, 6);
  const day = qsoDate.slice(6, 8);
  const hour = timeOn.slice(0, 2);
  const minute = timeOn.slice(2, 4);
  const second = timeOn.length >= 6 ? timeOn.slice(4, 6) : '00';
  return `${year}-${month}-${day}T${hour}:${minute}:${second}Z`;
}

function isoToAdifDateTime(qsoDateTimeUtc: string): { qsoDate: string; timeOn: string } {
  // Seconds are optional, as create and get accept them (TIME_ON is then HHMM, which ADIF allows).
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(qsoDateTimeUtc);
  if (!match) {
    throw new Error(`qsoDateTimeUtc is not a recognizable ISO 8601 UTC timestamp: ${quoted(qsoDateTimeUtc)}`);
  }
  const [, year, month, day, hour, minute, second] = match;
  return { qsoDate: `${year}${month}${day}`, timeOn: `${hour}${minute}${second ?? ''}` };
}

/**
 * Maps one parsed ADIF record to `QslCardData`. `fromCallsign` comes from ADIF's
 * `STATION_CALLSIGN` (the logging/own station) — not `CALL`, which is the *contacted* station —
 * falling back to `options.fromCallsign` if the record doesn't carry one (many loggers omit it).
 * Likewise `gridLocator` (documented as the *issuing* station's grid) maps from `MY_GRIDSQUARE`,
 * not ADIF's `GRIDSQUARE` (which is the contacted station's grid).
 *
 * `band`/`mode`/`rstSent`/`rstReceived`/`frequencyMhz` are passed through as-is: `QslCardData`
 * treats them as free-form strings with no validation, so an ADIF band name (e.g. "40m") is kept
 * as such rather than rewritten into this project's example format (e.g. "7MHz"); export accepts
 * both (see {@link adifBandFor}). `dxccEntity`/
 * `cqZone`/`ituZone` are likewise taken as-is, and — like `gridLocator`/`MY_GRIDSQUARE` above —
 * come from ADIF's `MY_`-prefixed (own-station) fields, not the unprefixed ones (which describe
 * the *contacted* station, paired with `CALL`): `MY_DXCC`, `MY_CQ_ZONE`, `MY_ITU_ZONE`. No attempt
 * is made to derive them from the callsign either — deriving a DXCC entity from a callsign prefix
 * is ambiguous for special-event/deleted/disputed entities, which is exactly the DXpedition case
 * these fields exist for.
 */
export function qslCardDataFromAdifRecord(record: AdifRecord, options: { fromCallsign?: string } = {}): QslCardData {
  for (const field of REQUIRED_ADIF_FIELDS) {
    if (!record[field]) {
      throw new Error(`ADIF record is missing required field ${field}`);
    }
  }

  const fromCallsign = record.STATION_CALLSIGN || options.fromCallsign;
  if (!fromCallsign) {
    throw new Error('ADIF record has no STATION_CALLSIGN; pass --from-callsign explicitly');
  }

  const data: QslCardData = {
    fromCallsign,
    toCallsign: record.CALL,
    qsoDateTimeUtc: adifDateTimeToIso(record.QSO_DATE, record.TIME_ON),
    band: record.BAND,
    mode: record.MODE,
    rstSent: record.RST_SENT,
    rstReceived: record.RST_RCVD,
  };
  if (record.MY_GRIDSQUARE) data.gridLocator = record.MY_GRIDSQUARE;
  const comment = record.COMMENT || record.NOTES;
  if (comment) data.comment = comment;
  if (record.FREQ) data.frequencyMhz = record.FREQ;
  if (record.MY_DXCC) data.dxccEntity = record.MY_DXCC;
  if (record.MY_CQ_ZONE) data.cqZone = record.MY_CQ_ZONE;
  if (record.MY_ITU_ZONE) data.ituZone = record.MY_ITU_ZONE;
  return data;
}

/**
 * ADIF's Band enumeration (ADIF 3.1.4): each band's name with its lower and upper edge in MHz.
 * `BAND` must be one of these names; a value like "7MHz" is not valid ADIF and logging software
 * may refuse the record or drop the band (found in the TODO-002 run, TODO-055).
 */
const ADIF_BANDS: readonly (readonly [name: string, lowerMhz: number, upperMhz: number])[] = [
  ['2190m', 0.1357, 0.1378],
  ['630m', 0.472, 0.479],
  ['560m', 0.501, 0.504],
  ['160m', 1.8, 2.0],
  ['80m', 3.5, 4.0],
  ['60m', 5.06, 5.45],
  ['40m', 7.0, 7.3],
  ['30m', 10.1, 10.15],
  ['20m', 14.0, 14.35],
  ['17m', 18.068, 18.168],
  ['15m', 21.0, 21.45],
  ['12m', 24.89, 24.99],
  ['10m', 28.0, 29.7],
  ['8m', 40, 45],
  ['6m', 50, 54],
  ['5m', 54.000001, 69.9],
  ['4m', 70, 71],
  ['2m', 144, 148],
  ['1.25m', 222, 225],
  ['70cm', 420, 450],
  ['33cm', 902, 928],
  ['23cm', 1240, 1300],
  ['13cm', 2300, 2450],
  ['9cm', 3300, 3500],
  ['6cm', 5650, 5925],
  ['3cm', 10000, 10500],
  ['1.25cm', 24000, 24250],
  ['6mm', 47000, 47200],
  ['4mm', 75500, 81000],
  ['2.5mm', 119980, 123000],
  ['2mm', 134000, 149000],
  ['1mm', 241000, 250000],
  ['submm', 300000, 7500000],
];

/**
 * Customary band names given as a frequency outside the band's own edges (e.g. "10MHz" for the
 * 10.1-10.15 MHz band, "1200MHz" for 1240-1300 MHz), keyed by that frequency in MHz.
 */
const NOMINAL_BANDS: ReadonlyMap<number, string> = new Map([
  [0.135, '2190m'],
  [0.136, '2190m'],
  [0.5, '560m'],
  [5, '60m'],
  [10, '30m'],
  [18, '17m'],
  [24, '12m'],
  [220, '1.25m'],
  [900, '33cm'],
  [1200, '23cm'],
  [5600, '6cm'],
]);

const UNIT_TO_MHZ: Readonly<Record<string, number>> = { khz: 0.001, mhz: 1, ghz: 1000 };

function bandForFrequency(mhz: number): string | undefined {
  return ADIF_BANDS.find(([, lower, upper]) => mhz >= lower && mhz <= upper)?.[0];
}

/**
 * The ADIF `BAND` for a card, or `undefined` when none can be told. `band` may already be an ADIF
 * band name (any case, as imported from ADIF) or a frequency with a unit, as this project's
 * examples write it ("7MHz", "430MHz", "135kHz", "10GHz"): that frequency is matched against the
 * band edges, then against the customary names. Failing that, `frequencyMhz` (the exact operating
 * frequency) is matched against the band edges.
 */
export function adifBandFor(data: Pick<QslCardData, 'band' | 'frequencyMhz'>): string | undefined {
  // The read path decodes on-chain data leniently, so a field may not be a string at all.
  const band: unknown = data.band;
  if (typeof band === 'string') {
    const compact = band.replace(/\s+/g, '').toLowerCase();
    const named = ADIF_BANDS.find(([name]) => name === compact);
    if (named) return named[0];
    const withUnit = /^(\d+(?:\.\d+)?)(khz|mhz|ghz)$/.exec(compact);
    if (withUnit) {
      // Rounded so that e.g. "1.2GHz" and "135kHz" compare equal to the table's 1200 and 0.135.
      const mhz = Number((Number(withUnit[1]) * UNIT_TO_MHZ[withUnit[2]]).toFixed(6));
      const found = bandForFrequency(mhz) ?? NOMINAL_BANDS.get(mhz);
      if (found) return found;
    }
  }
  return adifBandForFrequency(data.frequencyMhz);
}

/** The ADIF band an exact frequency in MHz (as `frequencyMhz` holds it) falls in, if any. */
export function adifBandForFrequency(frequencyMhz: unknown): string | undefined {
  if (typeof frequencyMhz !== 'string') return undefined;
  const frequency = frequencyMhz.trim();
  return /^\d+(?:\.\d+)?$/.test(frequency) ? bandForFrequency(Number(frequency)) : undefined;
}

/**
 * The reverse of {@link qslCardDataFromAdifRecord}: renders one ADIF record (no file header).
 * `BAND` is converted to ADIF's band enumeration by {@link adifBandFor}, and left out when it
 * cannot be told (the caller should warn). A value that is not printable ASCII is left out too
 * ({@link adifFieldsLeftOut}, the caller should warn); every other field is written as-is.
 */
export function qslCardDataToAdifRecord(data: QslCardData): string {
  const tags = adifFields(data)
    .filter((entry): entry is [string, string] => isAdifString(entry[1]) && entry[1] !== '')
    // LENGTH is a byte count per the ADIF spec, not a JS string length (see parseAdifRecords). Every
    // value written is ASCII (isAdifString), so the two agree; byteLength keeps it right regardless.
    .map(([name, value]) => `<${name}:${Buffer.byteLength(value, 'utf8')}>${value}`)
    .join('');
  return `${tags}<EOR>\n`;
}

/**
 * The fields {@link qslCardDataToAdifRecord} leaves out because their value is not an ADIF String
 * (ASCII 32–126): for example a Japanese comment, which the .adi format cannot carry (`COMMENT_INTL`
 * is not allowed in .adi files), or control characters from a card that did not go through
 * symqsl's CLI, which must not reach a terminal (qa-critic / security-critic, 2026-11-15).
 */
export function adifFieldsLeftOut(data: QslCardData): string[] {
  return adifFields(data)
    .filter(([, value]) => value !== undefined && value !== '' && !isAdifString(value))
    .map(([name]) => name);
}

// The read path decodes leniently, so a card made by another client may hold numbers, arrays or
// objects where a string belongs: those are left out too, never coerced (qa-critic, G4 round 2).
function isAdifString(value: unknown): value is string {
  return typeof value === 'string' && /^[\x20-\x7E]*$/.test(value);
}

function adifFields(data: QslCardData): [string, unknown][] {
  const { qsoDate, timeOn } = isoToAdifDateTime(data.qsoDateTimeUtc);
  return [
    ['STATION_CALLSIGN', data.fromCallsign],
    ['CALL', data.toCallsign],
    ['QSO_DATE', qsoDate],
    ['TIME_ON', timeOn],
    ['BAND', adifBandFor(data)],
    ['MODE', data.mode],
    ['RST_SENT', data.rstSent],
    ['RST_RCVD', data.rstReceived],
    ['MY_GRIDSQUARE', data.gridLocator],
    ['COMMENT', data.comment],
    ['FREQ', data.frequencyMhz],
    ['MY_DXCC', data.dxccEntity],
    ['MY_CQ_ZONE', data.cqZone],
    ['MY_ITU_ZONE', data.ituZone],
  ];
}
