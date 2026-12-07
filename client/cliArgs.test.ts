import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BOOLEAN_FLAGS, COMMANDS, type CommandKey, assertKnownArguments, parseArgs } from './cliArgs.js';

describe('parseArgs (TODO-087)', () => {
  it('separates flags, boolean flags and positional arguments', () => {
    const { flags, positional } = parseArgs(['ABC123', '--server', 'http://x', '--yes', 'more']);
    expect({ ...flags }).toEqual({ server: 'http://x', yes: 'true' });
    expect(positional).toEqual(['ABC123', 'more']);
  });

  it('refuses a flag given twice instead of letting the later one win', () => {
    expect(() => parseArgs(['--max-fee-xym', '1', '--max-fee-xym', '100'])).toThrow(
      '--max-fee-xym is given more than once',
    );
    expect(() => parseArgs(['--yes', '--yes'])).toThrow('--yes is given more than once');
  });

  it('refuses to take the next option as a value', () => {
    expect(() => parseArgs(['--server', '--yes'])).toThrow('--server requires a value (got the option "--yes")');
    expect(() => parseArgs(['--key-env'])).toThrow('--key-env requires a value');
  });

  it('refuses an option written with one dash or a typographic dash', () => {
    for (const arg of [
      '-max-fee-xym',
      '-y',
      '–max-fee-xym',
      '—network',
      '−yes',
      '－yes',
      'ーーyes',
      '\u00AD-yes',
      '\u2E3Ayes',
      '\u2E3Byes',
      '\uFE31yes',
      '\uFE32yes',
    ]) {
      expect(() => parseArgs(['create', arg, '1'])).toThrow('options start with two hyphens');
    }
  });

  it('refuses a value starting with a dash, except for free text', () => {
    expect(() => parseArgs(['--submission-file', '—accept-unverified'])).toThrow(
      '--submission-file does not take a value starting with a dash',
    );
    expect(() => parseArgs(['--submission-file', '-card.json'])).toThrow('does not take a value starting with a dash');
    expect({ ...parseArgs(['--method', '- in person', '--name', '-Club-']).flags }).toEqual({
      method: '- in person',
      name: '-Club-',
    });
  });

  it('refuses "--name=value" without repeating the value, and a bare "--"; prototype-like names stay plain keys', () => {
    expect(() => parseArgs(['--key-env=0123secret'])).toThrow('Use "--key-env <value>", not "--name=value"');
    expect(() => parseArgs(['--key-env=0123secret'])).not.toThrow('secret');
    expect(() => parseArgs(['--'])).toThrow('"--" alone is not an option');
    const { flags } = parseArgs(['--__proto__', 'x']);
    expect(Object.keys(flags)).toEqual(['__proto__']);
    expect(() => assertKnownArguments('get', ['A'], flags)).toThrow('--__proto__ is not an option of get');
  });
});

describe('assertKnownArguments (TODO-087)', () => {
  it('refuses a misspelt flag', () => {
    expect(() => assertKnownArguments('create', [], { 'max-fee-xm': '5' })).toThrow(
      '--max-fee-xm is not an option of create',
    );
  });

  it("refuses a flag that belongs to another command, or to another action's", () => {
    expect(() => assertKnownArguments('claim', ['JA1AAA'], { 'max-hash-lock-xym': '20' })).toThrow(
      '--max-hash-lock-xym is not an option of claim',
    );
    expect(() => assertKnownArguments('attest', ['cosign', 'f.json'], { 'max-fee-xym': '2' })).toThrow(
      '--max-fee-xym is not an option of attest cosign',
    );
    expect(() => assertKnownArguments('attestors', [], { name: 'x' })).toThrow(
      '--name is not an option of attestors list',
    );
    expect(() => assertKnownArguments('attestors', ['add', 'K'], { name: 'x', server: 'http://x' })).toThrow(
      '--server is not an option of attestors add',
    );
  });

  it('refuses leftover arguments, such as a value given to a flag that takes none', () => {
    const { flags, positional } = parseArgs(['--to-callsign', 'JA1AAA', '--accept-unverified', 'false']);
    expect(() => assertKnownArguments('create', positional, flags)).toThrow(
      'create takes no arguments besides its options, got 1 (--accept-unverified takes no value)',
    );
    expect(() => assertKnownArguments('attest', ['revoke', 'no'], { yes: 'true' })).toThrow(
      'attest revoke takes no arguments',
    );
    expect(() => assertKnownArguments('get', ['A', 'B'], {})).toThrow(
      'get takes 1 argument besides its options, got 2',
    );
    expect(() => assertKnownArguments('attestors', ['remove', 'K', 'L'], {})).toThrow(
      'attestors remove takes 1 argument',
    );
    // Too few is left to the command, whose message names the missing argument.
    expect(() => assertKnownArguments('get', [], {})).not.toThrow();
  });

  it("leaves an unknown command or action to the command's own usage message", () => {
    expect(() => assertKnownArguments('nope', ['x'], { anything: 'x' })).not.toThrow();
    expect(() => assertKnownArguments('attest', ['nope'], { anything: 'x' })).not.toThrow();
    expect(() => assertKnownArguments('attest', [], { anything: 'x' })).not.toThrow();
    expect(() => assertKnownArguments(undefined, [], { anything: 'x' })).not.toThrow();
  });
});

describe('COMMANDS', () => {
  const cliSource = readFileSync(new URL('cli.ts', import.meta.url), 'utf8');

  /** The usage text of cli.ts, one entry per command line (continuation lines joined). */
  function usageEntries(): { key: string; text: string }[] {
    const start = cliSource.indexOf("'Usage:\\n'");
    const end = cliSource.indexOf('--version\\n', start);
    expect(start).toBeGreaterThan(0);
    const entries: { key: string; text: string }[] = [];
    for (const line of cliSource.slice(start, end).split('\n')) {
      const command = /\$\{CLI\} ([a-z]+)(?: ([a-z]+))?/.exec(line);
      if (command) {
        const withAction = `${command[1]} ${command[2]}`;
        entries.push({ key: Object.hasOwn(COMMANDS, withAction) ? withAction : command[1], text: line });
      } else if (entries.length > 0) {
        entries[entries.length - 1].text += line;
      }
    }
    return entries;
  }

  const flagsIn = (text: string) => new Set([...text.matchAll(/--([a-z][a-z-]*)/g)].map((match) => match[1]));
  const keys = Object.keys(COMMANDS) as CommandKey[];

  it('matches the usage text, command by command, both ways', () => {
    const entries = usageEntries();
    expect(entries.length).toBe(14);
    for (const { key, text } of entries) {
      // `attestors` is one usage line for its three actions.
      const known = new Set<string>(
        keys.filter((k) => k === key || k.startsWith(`${key} `)).flatMap((k) => COMMANDS[k].flags),
      );
      expect(
        [...flagsIn(text)].filter((name) => !known.has(name)),
        key,
      ).toEqual([]);
      expect(
        [...known].filter((name) => !flagsIn(text).has(name)),
        key,
      ).toEqual([]);
    }
    const covered = new Set(entries.map(({ key }) => key));
    expect(keys.filter((k) => !covered.has(k) && !covered.has(k.split(' ')[0]))).toEqual([]);
  });

  it('accepts each command with all its flags and the right number of arguments', () => {
    for (const key of keys) {
      const [command, action] = key.split(' ');
      const { operands, flags } = COMMANDS[key];
      const given = Object.fromEntries(flags.map((name) => [name, BOOLEAN_FLAGS.has(name) ? 'true' : 'x']));
      const positional = [...(action ? [action] : []), ...Array<string>(operands).fill('A')];
      expect(() => assertKnownArguments(command, positional, { ...given, network: 'testnet' }), key).not.toThrow();
    }
  });

  it('lists every flag the CLI reads', () => {
    const source = cliSource + readFileSync(new URL('spendingLimits.ts', import.meta.url), 'utf8');
    const read = new Set(
      [...source.matchAll(/flags(?:\['([a-z-]+)'\]|\.([a-z]+)\b)/g)].map((match) => match[1] ?? match[2]),
    );
    const listed = new Set<string>(['network', ...Object.values(COMMANDS).flatMap(({ flags }) => flags)]);
    expect(read.size).toBeGreaterThan(20);
    expect([...read].filter((name) => !listed.has(name))).toEqual([]);
  });
});
