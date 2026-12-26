import { describe, expect, it } from 'vitest';
import { ADIF_BANDS, ADIF_MODES, isAdifBand, isAdifMode, normalizeAdifMode } from './adifValues.js';

describe('ADIF values (TODO-048)', () => {
  it('has the bands of ADIF 3.1.6, in their exact case', () => {
    expect(ADIF_BANDS).toHaveLength(33);
    expect(isAdifBand('40m')).toBe(true);
    for (const band of ['40M', '7MHz', '', ' 40m']) expect(isAdifBand(band)).toBe(false);
  });

  it('has every submode under one mode only, and none that is a mode itself', () => {
    const submodes = Object.values(ADIF_MODES).flat();
    expect(submodes).toHaveLength(193);
    expect(new Set(submodes).size).toBe(submodes.length);
    expect(submodes.filter((submode) => isAdifMode(submode))).toEqual([]);
  });

  it('accepts a mode with its own submode only', () => {
    expect(isAdifMode('FT8')).toBe(true);
    expect(isAdifMode('MFSK', 'FT4')).toBe(true);
    expect(isAdifMode('PSK', 'PSK125R')).toBe(true); // listed in the Mode table only
    expect(isAdifMode('SSB', 'FT4')).toBe(false);
    expect(isAdifMode('FT4')).toBe(false);
    expect(isAdifMode('ft8')).toBe(false);
    expect(isAdifMode('constructor')).toBe(false);
  });

  it.each([
    ['FT8', undefined, { mode: 'FT8' }],
    ['FT4', undefined, { mode: 'MFSK', submode: 'FT4' }],
    ['MFSK', 'FT4', { mode: 'MFSK', submode: 'FT4' }],
    ['FT4', 'FT4', { mode: 'MFSK', submode: 'FT4' }],
    [' usb ', '', { mode: 'SSB', submode: 'USB' }],
    ['CW', 'cw', { mode: 'CW' }],
    ['psk31', undefined, { mode: 'PSK', submode: 'PSK31' }],
    ['MFSK', 'MFSK128L', { mode: 'MFSK', submode: 'MFSK128L' }],
    ['OLIVIA', 'olivia 8/250', { mode: 'OLIVIA', submode: 'OLIVIA 8/250' }],
  ])('normalizes MODE %j with SUBMODE %j', (mode, submode, expected) => {
    expect(normalizeAdifMode(mode, submode)).toEqual(expected);
  });

  it.each([
    ['PHONE', undefined],
    ['', undefined],
    ['SSB', 'FT4'],
    ['FT4', 'JS8'],
    ['__proto__', undefined],
    ['\u017fsb', undefined], // upper-cased, it would read SSB
    ['MFSK', 'F\uff344'],
  ])('never guesses: MODE %j with SUBMODE %j', (mode, submode) => {
    expect(normalizeAdifMode(mode, submode)).toBeUndefined();
  });
});
