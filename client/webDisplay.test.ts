import { describe, expect, it } from 'vitest';
import { encodeQslMessage } from '../src/qsl/message.js';
import { displaySafe as cliDisplaySafe } from './displaySafe.js';

interface WebDisplay {
  displaySafe(text: string): string;
  decodeMessage(hex: unknown): unknown;
}

// A non-literal specifier: web/ is plain browser JS outside every tsconfig, so TypeScript must not
// try to resolve (and type) it.
const webDisplayPath = '../web/display.js';
const web = (await import(webDisplayPath)) as WebDisplay;

// The browser page can't import the CLI's TypeScript, so it carries its own copy of the escaping
// rule; these vectors keep the two from drifting apart (qa-critic finding, TODO-031).
const VECTORS = [
  'JA1‮ZZZ',
  'a​b⁦c﻿',
  'x\u009by',
  'a\u007fb­c d e',
  'x\u{e0041}y',
  'tab\there',
  'JA1ZZZ 599 こんにちは',
  '',
];

describe('web/display.js displaySafe', () => {
  it.each(VECTORS)('agrees with the CLI on %j', (text) => {
    expect(web.displaySafe(text)).toBe(cliDisplaySafe(text));
  });

  it('escapes newlines too, unlike the CLI', () => {
    expect(web.displaySafe('a\nb\rc')).toBe('a\\u000ab\\u000dc');
  });
});

describe('web/display.js decodeMessage', () => {
  const card = { fromCallsign: 'JA1ZZZ', comment: 'こんにちは' };
  const hexOf = (bytes: Uint8Array | number[]) => Buffer.from(bytes).toString('hex');

  it('decodes a plain (0x00-prefixed) UTF-8 JSON message', () => {
    expect(web.decodeMessage(hexOf(encodeQslMessage(card as never)))).toEqual(card);
  });

  it.each([
    ['no 0x00 prefix', hexOf(Buffer.from(JSON.stringify(card)))],
    ['an encrypted (0x01) message', '01' + hexOf(Buffer.from('{}'))],
    ['invalid UTF-8', '00' + hexOf([0x7b, 0xff, 0x7d])],
    ['bad JSON', '00' + hexOf(Buffer.from('{'))],
    ['JSON that is not an object', '00' + hexOf(Buffer.from('[1]'))],
    ['JSON null', '00' + hexOf(Buffer.from('null'))],
    ['odd-length hex', '001'],
    ['a non-string', 42],
  ])('returns undefined for %s', (_name, hex) => {
    expect(web.decodeMessage(hex)).toBeUndefined();
  });
});
