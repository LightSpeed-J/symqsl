import { describe, expect, it } from 'vitest';
import { displaySafe } from './displaySafe.js';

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
