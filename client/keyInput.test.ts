import { afterEach, describe, expect, it } from 'vitest';
import { INITIAL_MASKED_INPUT, applyMaskedInput, readPrivateKey } from './keyInput.js';
import type { MaskedInputResult } from './keyInput.js';

/** Feeds chunks one after another, as the terminal would deliver them. */
function typeChunks(...chunks: string[]): MaskedInputResult {
  let result: MaskedInputResult = { kind: 'pending', state: INITIAL_MASKED_INPUT };
  for (const chunk of chunks) {
    if (result.kind !== 'pending') return result;
    result = applyMaskedInput(result.state, chunk);
  }
  return result;
}

describe('applyMaskedInput', () => {
  it('submits the typed line on Enter, trimmed, whether typed key by key or pasted at once', () => {
    expect(typeChunks('a', 'b', 'c', '\r')).toEqual({ kind: 'submit', value: 'abc' });
    expect(typeChunks(` ${'f'.repeat(64)} \r`)).toEqual({ kind: 'submit', value: 'f'.repeat(64) });
    expect(typeChunks('abc\n')).toEqual({ kind: 'submit', value: 'abc' });
  });

  it('stays pending until Enter, and ignores anything after Enter in the same chunk', () => {
    expect(typeChunks('abc')).toEqual({ kind: 'pending', state: { value: 'abc', escape: 'none' } });
    expect(typeChunks('ab\rcd')).toEqual({ kind: 'submit', value: 'ab' });
  });

  it('deletes the last character on Backspace (DEL or BS), and nothing on an empty line', () => {
    expect(typeChunks('abc\u007f\u007fx\r')).toEqual({ kind: 'submit', value: 'ax' });
    expect(typeChunks('ab\b\r')).toEqual({ kind: 'submit', value: 'a' });
    expect(typeChunks('\u007fa\r')).toEqual({ kind: 'submit', value: 'a' });
  });

  it('cancels on Ctrl-C', () => {
    expect(typeChunks('abc', '\u0003')).toEqual({ kind: 'cancel' });
    // Even inside an unfinished escape sequence, where other bytes are swallowed.
    expect(typeChunks('a\u001b[1', '\u0003')).toEqual({ kind: 'cancel' });
    expect(typeChunks('a\u001b\u0003')).toEqual({ kind: 'cancel' });
  });

  it('treats Ctrl-D as end of input only on an empty line', () => {
    expect(typeChunks('\u0004')).toEqual({ kind: 'submit', value: '' });
    expect(typeChunks('ab\u0004c\r')).toEqual({ kind: 'submit', value: 'abc' });
  });

  it('drops escape sequences such as arrow keys, even when split across chunks', () => {
    expect(typeChunks('a\u001b[Db\u001b[1;5C\r')).toEqual({ kind: 'submit', value: 'ab' });
    expect(typeChunks('a\u001b', '[', 'D', 'b\r')).toEqual({ kind: 'submit', value: 'ab' });
    expect(typeChunks('a\u001bOAb\r')).toEqual({ kind: 'submit', value: 'ab' });
    expect(typeChunks('a\u001bxb\r')).toEqual({ kind: 'submit', value: 'ab' });
  });

  it('drops other control characters', () => {
    expect(typeChunks('a\tb\u0015c\r')).toEqual({ kind: 'submit', value: 'abc' });
  });
});

const ENV_VAR_NAME = 'SYMQSL_TEST_PRIVATE_KEY';

describe('readPrivateKey', () => {
  afterEach(() => {
    delete process.env[ENV_VAR_NAME];
  });

  it('trims the environment variable value, matching the interactive masked prompt path', async () => {
    // Regression test for a Medium security finding (security-critic, 2026-09-13): the interactive
    // masked prompt already trimmed its answer (`resolve(answer.trim())`), but the env-var path did
    // not — a stray trailing newline or space (easy to pick up from a copy-paste into a `.env` file
    // or `export` statement) would silently produce a different, invalid key.
    process.env[ENV_VAR_NAME] = `  ${'a'.repeat(64)}  \n`;
    const key = await readPrivateKey(ENV_VAR_NAME, 'Private key');
    expect(key).toBe('a'.repeat(64));
  });
});
