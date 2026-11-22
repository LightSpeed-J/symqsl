import { describe, expect, it } from 'vitest';
import { consentModeError, isYes } from './consent.js';

describe('y/N answers (TODO-030 (b))', () => {
  it('takes only y or yes as a yes', () => {
    for (const yes of ['y', 'Y', 'yes', ' YES ']) expect(isYes(yes)).toBe(true);
    for (const no of ['', 'n', 'no', 'yy', 'yes please', '1'.repeat(64)]) expect(isYes(no)).toBe(false);
  });
});

describe('consentModeError', () => {
  it('needs a terminal unless --yes is given', () => {
    expect(consentModeError({ what: 'approve', assumeYes: false, interactive: true })).toBeUndefined();
    expect(consentModeError({ what: 'approve', assumeYes: true, interactive: false })).toBeUndefined();
    expect(consentModeError({ what: 'approve', assumeYes: false, interactive: false })).toBe(
      'approve needs an interactive terminal to confirm, or --yes to skip confirmation',
    );
  });
});
