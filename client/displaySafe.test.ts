import { describe, expect, it } from 'vitest';
import { displaySafe, displaySafeLine, quoted } from './displaySafe.js';

describe('displaySafe', () => {
  it('escapes bidi overrides and other invisible format characters', () => {
    expect(displaySafe('JA1\u202eZZZ')).toBe('JA1\\u202eZZZ');
    expect(displaySafe('a\u200bb\u2066c\ufeff')).toBe('a\\u200bb\\u2066c\\ufeff');
  });

  it('escapes C1 control characters', () => {
    expect(displaySafe('x\u009by')).toBe('x\\u009by');
  });

  it('escapes DEL, soft hyphen, line/paragraph separators, and astral tag characters', () => {
    expect(displaySafe('a\u007fb\u00adc\u2028d\u2029e')).toBe('a\\u007fb\\u00adc\\u2028d\\u2029e');
    expect(displaySafe('x\u{e0041}y')).toBe('x\\udb40\\udc41y');
  });

  it('keeps the layout newlines of pretty-printed JSON', () => {
    expect(displaySafe('{\n  "a": 1\n}')).toBe('{\n  "a": 1\n}');
  });

  it('leaves ordinary text, including Japanese, untouched', () => {
    expect(displaySafe('JA1ZZZ 599 こんにちは')).toBe('JA1ZZZ 599 こんにちは');
  });

  it('keeps JSON output parseable, including characters above U+FFFF (flag emoji tags)', () => {
    const value = { comment: 'flag \u{1F3F4}\u{E0067}\u{E0062}\u{E007F} \u202E73', n: 1 };
    const shown = displaySafe(JSON.stringify(value, null, 2));
    expect(shown).not.toMatch(/[\u202E\u{E0000}-\u{E007F}]/u);
    expect(JSON.parse(shown)).toEqual(value);
  });
});

describe('displaySafeLine', () => {
  it('escapes newlines as well as the characters displaySafe escapes', () => {
    expect(displaySafeLine('bad\nAPPROVED\u202E', 100)).toBe('bad\\nAPPROVED\\u202e');
  });

  it('cuts long text short and says how many characters were left out', () => {
    expect(displaySafeLine('a'.repeat(15), 10)).toBe(`${'a'.repeat(10)}… (5 more characters not shown)`);
  });

  it('never splits a surrogate pair when cutting, and counts it as one character', () => {
    expect(displaySafeLine(`${'a'.repeat(9)}😀b`, 10)).toBe(`${'a'.repeat(9)}… (2 more characters not shown)`);
  });

  it('leaves short text without newlines as it is', () => {
    expect(displaySafeLine('symqsl GET /qsl/x failed (404)', 100)).toBe('symqsl GET /qsl/x failed (404)');
  });
});

describe('quoted', () => {
  it('quotes a server value on one line', () => {
    expect(quoted('testnet\nApproved.')).toBe('"testnet\\nApproved."');
    expect(quoted(undefined)).toBe('undefined');
    expect(quoted('x'.repeat(300))).toContain('more characters not shown');
  });
});
