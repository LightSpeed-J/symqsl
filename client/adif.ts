import type { QslCardData } from '../src/qsl/types.js';

/** One ADIF record's fields, keyed by their (upper-cased) ADIF field name. */
export type AdifRecord = Record<string, string>;

// The length is optional because ADIF's `<EOR>`/`<EOH>` control tags carry no data (and no
// `:LENGTH`) — only genuine data fields like `<CALL:6>` do.
const TAG_PATTERN = /<([A-Za-z_][A-Za-z0-9_]*)(?::(\d+)(?::[A-Za-z]+)?)?>/y;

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
  const year = qsoDate.slice(0, 4);
  const month = qsoDate.slice(4, 6);
  const day = qsoDate.slice(6, 8);
  const hour = timeOn.slice(0, 2);
  const minute = timeOn.slice(2, 4);
  const second = timeOn.length >= 6 ? timeOn.slice(4, 6) : '00';
  return `${year}-${month}-${day}T${hour}:${minute}:${second}Z`;
}

function isoToAdifDateTime(qsoDateTimeUtc: string): { qsoDate: string; timeOn: string } {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(qsoDateTimeUtc);
  if (!match) {
    throw new Error(`qsoDateTimeUtc is not a recognizable ISO 8601 UTC timestamp: ${qsoDateTimeUtc}`);
  }
  const [, year, month, day, hour, minute, second] = match;
  return { qsoDate: `${year}${month}${day}`, timeOn: `${hour}${minute}${second}` };
}

/**
 * Maps one parsed ADIF record to `QslCardData`. `fromCallsign` comes from ADIF's
 * `STATION_CALLSIGN` (the logging/own station) — not `CALL`, which is the *contacted* station —
 * falling back to `options.fromCallsign` if the record doesn't carry one (many loggers omit it).
 * Likewise `gridLocator` (documented as the *issuing* station's grid) maps from `MY_GRIDSQUARE`,
 * not ADIF's `GRIDSQUARE` (which is the contacted station's grid).
 *
 * `band`/`mode`/`rstSent`/`rstReceived`/`frequencyMhz` are passed through as-is: `QslCardData`
 * treats them as free-form strings with no validation, so no attempt is made to normalize ADIF's
 * band names (e.g. "40m") against this project's own example format (e.g. "7MHz"). `dxccEntity`/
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

/** The reverse of {@link qslCardDataFromAdifRecord}: renders one ADIF record (no file header). */
export function qslCardDataToAdifRecord(data: QslCardData): string {
  const { qsoDate, timeOn } = isoToAdifDateTime(data.qsoDateTimeUtc);
  const fields: [string, string | undefined][] = [
    ['STATION_CALLSIGN', data.fromCallsign],
    ['CALL', data.toCallsign],
    ['QSO_DATE', qsoDate],
    ['TIME_ON', timeOn],
    ['BAND', data.band],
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

  const tags = fields
    .filter((entry): entry is [string, string] => Boolean(entry[1]))
    // LENGTH is a byte count per the ADIF spec, not a JS string length (see parseAdifRecords) —
    // using value.length here would under-declare the length of any non-ASCII value, since the
    // string will actually be written out as UTF-8 bytes by whatever writes this to stdout/a file.
    .map(([name, value]) => `<${name}:${Buffer.byteLength(value, 'utf8')}>${value}`)
    .join('');
  return `${tags}<EOR>\n`;
}
