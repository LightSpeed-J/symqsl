import { describe, expect, it } from 'vitest';
import { TriageError, checkBeforeActing, exportTargets, inside, numbersOf, parseIssueNumber } from './triageCore.mjs';

// The issue index and pull-request list as `gh … --json` writes them (TODO-098).
const INDEX = [
  { number: 12, state: 'OPEN', updatedAt: 'u12' },
  { number: 11, state: 'OPEN', updatedAt: 'u11' },
  { number: 5, state: 'CLOSED', updatedAt: 'u5' },
];
const PULLS = [{ number: 14, state: 'MERGED' }];

describe('triage numbers (TODO-098)', () => {
  it('reads only plain decimal issue numbers', () => {
    expect(parseIssueNumber('12')).toBe(12);
    for (const bad of ['0', '012', '-1', '+1', '1.0', '1e3', '0x10', '12 ', '', '12345678', '#12']) {
      expect(parseIssueNumber(bad)).toBeUndefined();
    }
  });

  it('refuses a list entry without a valid number', () => {
    expect(numbersOf(INDEX, 'x')).toEqual([12, 11, 5]);
    expect(() => numbersOf({}, 'x')).toThrow(TriageError);
    expect(() => numbersOf([{ number: '12' }], 'x')).toThrow('x has an entry without a valid number');
    expect(() => numbersOf([null], 'x')).toThrow(TriageError);
  });

  it('exports every open issue by default, or the issues asked for, never a pull request or an unknown number', () => {
    expect(exportTargets([], INDEX, PULLS)).toEqual([11, 12]);
    expect(exportTargets([5, 12, 5], INDEX, PULLS)).toEqual([5, 12]);
    expect(() => exportTargets([14], INDEX, PULLS)).toThrow('#14 is a pull request, not an issue');
    expect(() => exportTargets([13], INDEX, PULLS)).toThrow('#13 is not in the issue index');
  });
});

describe('paths (TODO-098)', () => {
  it('tells a directory inside another from a lookalike or one outside', () => {
    expect(inside('/tmp/x', '/tmp/x')).toBe(true);
    expect(inside('/tmp/x/symqsl-triage-a', '/tmp/x')).toBe(true);
    expect(inside('/tmp/xy', '/tmp/x')).toBe(false);
    expect(inside('/tmp', '/tmp/x')).toBe(false);
    expect(inside('/repo/..data', '/repo')).toBe(true);
    expect(inside('/other', '/repo')).toBe(false);
  });
});

describe('the check before acting (TODO-098)', () => {
  const lists = { issueNumbers: [12, 11, 5], pullNumbers: [14] };
  const exported = { number: 12, updatedAt: 'u12', digest: 'd' };

  it('passes an exported issue that has not changed', () => {
    expect(
      checkBeforeActing(12, { ...lists, exported, current: { updatedAt: 'u12', state: 'OPEN', digest: 'd' } }),
    ).toBe('OK (open)');
    expect(
      checkBeforeActing(12, { ...lists, exported, current: { updatedAt: 'u12', state: 'CLOSED', digest: 'd' } }),
    ).toBe('OK (closed)');
  });

  it('stops on a change, a pull request, an unknown or unexported number, or an unreadable state', () => {
    const changed = checkBeforeActing(12, {
      ...lists,
      exported,
      current: { updatedAt: 'later', state: 'OPEN', digest: 'd' },
    });
    expect(changed).toBe('NG: changed since the export (export and triage it again)');
    expect(checkBeforeActing(14, { ...lists, exported, current: undefined })).toMatch(/^NG: a pull request/);
    expect(checkBeforeActing(13, { ...lists, exported, current: undefined })).toMatch(/^NG: not in the exported/);
    expect(checkBeforeActing(11, { ...lists, exported: undefined, current: undefined })).toMatch(/^NG: not exported/);
    expect(checkBeforeActing(12, { ...lists, exported, current: undefined })).toMatch(/^NG: could not read/);
    // Content edited without a new updatedAt (e.g. a comment) still counts as a change.
    const edited = { updatedAt: 'u12', state: 'OPEN', digest: 'other' };
    expect(checkBeforeActing(12, { ...lists, exported, current: edited })).toMatch(/^NG: changed/);
  });

  it('never passes on missing updatedAt values or an export file for another number', () => {
    const none = { updatedAt: undefined, state: 'OPEN', digest: 'd' };
    expect(checkBeforeActing(12, { ...lists, exported: { ...exported, updatedAt: undefined }, current: none })).toMatch(
      /^NG: its export file/,
    );
    expect(checkBeforeActing(12, { ...lists, exported, current: none })).toMatch(/^NG: could not read/);
    const current = { updatedAt: 'u12', state: 'OPEN', digest: 'd' };
    expect(checkBeforeActing(12, { ...lists, exported: { ...exported, number: 11 }, current })).toMatch(
      /^NG: its export file/,
    );
  });
});
