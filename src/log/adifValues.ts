// ADIF's enumerations as log records use them (TODO-048, design study
// docs/architecture/design-study-log-records.md §3.3), copied from the ADIF 3.1.6 specification
// (https://adif.org/316/ADIF_316.htm, read 2026-12-26). Pure data and lookups, shared by the CLI and
// the server, so both accept exactly the same values. Never add a value that is not in ADIF: both
// stations' logs must reduce to the same names, or a genuine QSO would not match.

/**
 * ADIF's Band enumeration (ADIF 3.1.6): each band's name with its lower and upper edge in MHz.
 * `BAND` must be one of these names; a value like "7MHz" is not valid ADIF and logging software
 * may refuse the record or drop the band (found in the TODO-002 run, TODO-055).
 */
export const ADIF_BANDS: readonly (readonly [name: string, lowerMhz: number, upperMhz: number])[] = [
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

const BAND_NAMES = new Set(ADIF_BANDS.map(([name]) => name));

/** Whether `band` is an ADIF band name, exactly as ADIF writes it (lower case). */
export function isAdifBand(band: string): boolean {
  return BAND_NAMES.has(band);
}

/**
 * ADIF's Mode enumeration without its import-only values, each with its submodes: those of the
 * Submode enumeration and those only the Mode table lists (e.g. PSK125R). Every import-only mode is
 * the name of a submode, so {@link normalizeAdifMode} covers them.
 */
export const ADIF_MODES: Readonly<Record<string, readonly string[]>> = {
  AM: [],
  ARDOP: [],
  ATV: [],
  CHIP: ['CHIP128', 'CHIP64'],
  CLO: [],
  CONTESTI: [],
  CW: ['PCW'],
  DIGITALVOICE: ['C4FM', 'DMR', 'DSTAR', 'FREEDV', 'M17'],
  DOMINO: ['DOM-M', 'DOM11', 'DOM16', 'DOM22', 'DOM4', 'DOM44', 'DOM5', 'DOM8', 'DOM88', 'DOMINOEX', 'DOMINOF'],
  DYNAMIC: ['VARA FM 1200', 'VARA FM 9600', 'VARA HF', 'VARA SATELLITE'],
  FAX: [],
  FM: [],
  FSK441: [],
  FSK: ['SCAMP_FAST', 'SCAMP_SLOW', 'SCAMP_VSLOW'],
  FT8: [],
  HELL: ['FMHELL', 'FSKH105', 'FSKH245', 'FSKHELL', 'HELL80', 'HELLX5', 'HELLX9', 'HFSK', 'PSKHELL', 'SLOWHELL'],
  ISCAT: ['ISCAT-A', 'ISCAT-B'],
  JT4: ['JT4A', 'JT4B', 'JT4C', 'JT4D', 'JT4E', 'JT4F', 'JT4G'],
  JT6M: [],
  JT9: [
    'JT9-1',
    'JT9-10',
    'JT9-2',
    'JT9-30',
    'JT9-5',
    'JT9A',
    'JT9B',
    'JT9C',
    'JT9D',
    'JT9E',
    'JT9E FAST',
    'JT9F',
    'JT9F FAST',
    'JT9G',
    'JT9G FAST',
    'JT9H',
    'JT9H FAST',
  ],
  JT44: [],
  JT65: ['JT65A', 'JT65B', 'JT65B2', 'JT65C', 'JT65C2'],
  MFSK: [
    'FSQCALL',
    'FST4',
    'FST4W',
    'FT4',
    'JS8',
    'JTMS',
    'MFSK11',
    'MFSK128',
    'MFSK128L',
    'MFSK16',
    'MFSK22',
    'MFSK31',
    'MFSK32',
    'MFSK4',
    'MFSK64',
    'MFSK64L',
    'MFSK8',
    'Q65',
  ],
  MSK144: [],
  MTONE: ['SCAMP_OO', 'SCAMP_OO_SLW'],
  MT63: [],
  OLIVIA: [
    'OLIVIA 16/1000',
    'OLIVIA 16/500',
    'OLIVIA 32/1000',
    'OLIVIA 4/125',
    'OLIVIA 4/250',
    'OLIVIA 8/250',
    'OLIVIA 8/500',
  ],
  OPERA: ['OPERA-BEACON', 'OPERA-QSO'],
  PAC: ['PAC2', 'PAC3', 'PAC4'],
  PAX: ['PAX2'],
  PKT: [],
  PSK: [
    '8PSK1000',
    '8PSK1000F',
    '8PSK1200F',
    '8PSK125',
    '8PSK125F',
    '8PSK125FL',
    '8PSK250',
    '8PSK250F',
    '8PSK250FL',
    '8PSK500',
    '8PSK500F',
    'FSK31',
    'PSK10',
    'PSK1000',
    'PSK1000C2',
    'PSK1000R',
    'PSK1000RC2',
    'PSK125',
    'PSK125C12',
    'PSK125R',
    'PSK125RC10',
    'PSK125RC12',
    'PSK125RC16',
    'PSK125RC4',
    'PSK125RC5',
    'PSK250',
    'PSK250C6',
    'PSK250R',
    'PSK250RC2',
    'PSK250RC3',
    'PSK250RC5',
    'PSK250RC6',
    'PSK250RC7',
    'PSK31',
    'PSK500',
    'PSK500C2',
    'PSK500C4',
    'PSK500R',
    'PSK500RC2',
    'PSK500RC3',
    'PSK500RC4',
    'PSK63',
    'PSK63F',
    'PSK63RC10',
    'PSK63RC20',
    'PSK63RC32',
    'PSK63RC4',
    'PSK63RC5',
    'PSK800C2',
    'PSK800RC2',
    'PSKAM10',
    'PSKAM31',
    'PSKAM50',
    'PSKFEC31',
    'QPSK125',
    'QPSK250',
    'QPSK31',
    'QPSK500',
    'QPSK63',
    'SIM31',
  ],
  PSK2K: [],
  Q15: [],
  QRA64: ['QRA64A', 'QRA64B', 'QRA64C', 'QRA64D', 'QRA64E'],
  ROS: ['ROS-EME', 'ROS-HF', 'ROS-MF'],
  RTTY: ['ASCI'],
  RTTYM: [],
  SSB: ['LSB', 'USB'],
  SSTV: [],
  T10: [],
  THOR: [
    'THOR-M',
    'THOR100',
    'THOR11',
    'THOR16',
    'THOR22',
    'THOR25X4',
    'THOR4',
    'THOR5',
    'THOR50X1',
    'THOR50X2',
    'THOR8',
  ],
  THRB: ['THRBX', 'THRBX1', 'THRBX2', 'THRBX4', 'THROB1', 'THROB2', 'THROB4'],
  TOR: ['AMTORFEC', 'GTOR', 'NAVTEX', 'SITORB'],
  V4: [],
  VOI: [],
  WINMOR: [],
  WSPR: [],
};

const SUBMODES = new Map(Object.entries(ADIF_MODES).map(([mode, submodes]) => [mode, new Set(submodes)]));
/** Each submode belongs to exactly one mode (checked by `adifValues.test.ts`). */
const MODE_OF_SUBMODE = new Map(
  Object.entries(ADIF_MODES).flatMap(([mode, submodes]) => submodes.map((submode) => [submode, mode] as const)),
);

const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;

export interface AdifMode {
  mode: string;
  submode?: string;
}

/** Whether `mode` and `submode` are ADIF values that belong together, exactly as ADIF writes them. */
export function isAdifMode(mode: string, submode?: string): boolean {
  const submodes = SUBMODES.get(mode);
  return submodes !== undefined && (submode === undefined || submodes.has(submode));
}

/**
 * The one form of a logged mode: ADIF names in upper case, and a submode logged as the mode (`FT4`,
 * `USB`, ADIF's import-only modes) moved to `submode` under its mode. Returns `undefined` when the
 * values are not in ADIF or contradict each other; nothing is guessed.
 */
export function normalizeAdifMode(mode: string, submode?: string): AdifMode | undefined {
  // Refused rather than case-mapped: "\u017fsb" would become "SSB".
  if (!PRINTABLE_ASCII.test(mode + (submode ?? ''))) return undefined;
  const loggedMode = mode.trim().toUpperCase();
  const trimmedSubmode = submode?.trim().toUpperCase();
  const loggedSubmode = trimmedSubmode === '' ? undefined : trimmedSubmode;
  if (SUBMODES.has(loggedMode)) {
    // Some programs repeat the mode as the submode, which says nothing more.
    if (loggedSubmode === undefined || loggedSubmode === loggedMode) return { mode: loggedMode };
    return isAdifMode(loggedMode, loggedSubmode) ? { mode: loggedMode, submode: loggedSubmode } : undefined;
  }
  const parent = MODE_OF_SUBMODE.get(loggedMode);
  if (parent === undefined || (loggedSubmode !== undefined && loggedSubmode !== loggedMode)) return undefined;
  return { mode: parent, submode: loggedMode };
}
