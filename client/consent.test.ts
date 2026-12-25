import { describe, expect, it } from 'vitest';
import { consentPlan, hiddenQuestionError, isYes, personNeededError } from './consent.js';

describe('y/N answers (TODO-030 (b))', () => {
  it('takes only y or yes as a yes', () => {
    for (const yes of ['y', 'Y', 'yes', ' YES ']) expect(isYes(yes)).toBe(true);
    for (const no of ['', 'n', 'no', 'yy', 'yes please', '1'.repeat(64)]) expect(isYes(no)).toBe(false);
  });
});

describe('consentPlan', () => {
  const plan = (assumeYes: boolean, interactive: boolean) => consentPlan({ what: 'approve', assumeYes, interactive });

  it('needs a terminal unless --yes is given', () => {
    expect(plan(false, true)).toEqual({ kind: 'ask' });
    expect(plan(true, false)).toEqual({ kind: 'skip' });
    expect(plan(false, false)).toEqual({
      kind: 'refuse',
      message: 'approve needs an interactive terminal to confirm, or --yes to skip confirmation',
    });
  });

  it('asks at a terminal even with --yes, and says why (TODO-067)', () => {
    expect(plan(true, true)).toMatchObject({ kind: 'ask', note: expect.stringContaining('--yes') as string });
  });
});

describe('hiddenQuestionError (TODO-067)', () => {
  it('refuses to ask where the question can not be seen', () => {
    expect(hiddenQuestionError({ interactive: true, questionVisible: true })).toBeUndefined();
    expect(hiddenQuestionError({ interactive: false, questionVisible: false })).toBeUndefined();
    expect(hiddenQuestionError({ interactive: true, questionVisible: false })).toMatch(/would not be visible/);
  });
});

describe('personNeededError (TODO-067)', () => {
  it('refuses without a terminal and names no option that would help', () => {
    expect(personNeededError({ what: 'attestors add', interactive: true })).toBeUndefined();
    const message = personNeededError({ what: 'attestors add', interactive: false });
    expect(message).toMatch(/^attestors add needs an interactive terminal/);
    expect(message).not.toContain('--');
  });
});
