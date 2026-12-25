/**
 * Command-line argument parsing for `cli.ts` (TODO-087). Strict on purpose: a misspelt safety flag
 * (`--max-fee-xm`, `--expect-acount`) must stop the command rather than be ignored, a flag must not
 * swallow the next flag as its value (`--server --yes`), and a flag given twice is refused rather
 * than silently letting the later one win. Leftover arguments are refused too (see
 * {@link assertKnownArguments}).
 */

/** Flags that take no value. */
export const BOOLEAN_FLAGS: ReadonlySet<string> = new Set(['yes', 'accept-unverified', 'prune']);

export interface ParsedArgs {
  readonly flags: Readonly<Record<string, string>>;
  readonly positional: string[];
}

// One dash, or a dash-like character that word processors, chat apps and input methods put in place
// of "-" (soft hyphen, hyphen, en and em dashes, minus sign, two- and three-em dashes, vertical and
// small dashes, full-width hyphen-minus, the Japanese long vowel mark): never the start of a hash, a
// callsign, a key, a number or a file this CLI reads, but often a mistyped flag.
const DASH_START = /^[-\u00AD\u2010-\u2015\u2212\u2E3A\u2E3B\uFE31\uFE32\uFE58\uFE63\uFF0D\u30FC]/;

/** Free-text flags, whose value may start with a dash. */
const FREE_TEXT_FLAGS: ReadonlySet<string> = new Set(['method', 'name']);

export function parseArgs(args: readonly string[]): ParsedArgs {
  // No prototype: a flag named like an Object.prototype member (`--__proto__`) is just an unknown flag.
  const flags = Object.create(null) as Record<string, string>;
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith('--')) {
      if (DASH_START.test(arg)) throw new Error(`"${arg}" is not an option: options start with two hyphens (--)`);
      positional.push(arg);
      continue;
    }
    // Only the part before "=": the value may be something secret pasted in the wrong place.
    if (arg.includes('=')) throw new Error(`Use "${arg.slice(0, arg.indexOf('='))} <value>", not "--name=value"`);
    const name = arg.slice(2);
    if (name === '') throw new Error('"--" alone is not an option');
    if (Object.hasOwn(flags, name)) throw new Error(`--${name} is given more than once`);
    if (BOOLEAN_FLAGS.has(name)) {
      flags[name] = 'true';
      continue;
    }
    const value = args[++i];
    if (value === undefined) throw new Error(`--${name} requires a value`);
    if (value.startsWith('--')) throw new Error(`--${name} requires a value (got the option "${value}")`);
    // A mistyped flag here would be taken as the value, and the flag itself lost.
    if (DASH_START.test(value) && !FREE_TEXT_FLAGS.has(name)) {
      throw new Error(`--${name} does not take a value starting with a dash ("${value}")`);
    }
    flags[name] = value;
  }
  return { flags, positional };
}

const SPENDING_LIMIT_FLAGS = [
  'max-fee-xym',
  'max-hash-lock-xym',
  'max-hash-lock-duration-blocks',
  'min-hash-lock-duration-blocks',
] as const;

/**
 * What each command takes besides `--network`, which every command takes: its flags, and how many
 * positional arguments (after the action, for `attest` and `attestors`). Keyed by command, or by
 * `command action` for `attest` and `attestors`, whose actions read different flags.
 */
export const COMMANDS = {
  create: {
    operands: 0,
    flags: [
      'server',
      'key-env',
      'qsl-data',
      'adif-file',
      'from-callsign',
      'recipient-public-key',
      'to-callsign',
      'accept-unverified',
      'expect-account',
      'submission-file',
      'ics',
      ...SPENDING_LIMIT_FLAGS,
    ],
  },
  resubmit: { operands: 1, flags: ['server', 'key-env', 'ics'] },
  approve: { operands: 1, flags: ['server', 'key-env', 'yes'] },
  get: { operands: 1, flags: ['server', 'format'] },
  register: { operands: 0, flags: ['server', 'key-env'] },
  pending: { operands: 0, flags: ['server', 'public-key'] },
  claim: { operands: 1, flags: ['server', 'key-env', 'yes', 'max-fee-xym'] },
  lookup: { operands: 1, flags: ['server'] },
  outbox: { operands: 0, flags: ['server', 'prune'] },
  'attest create': {
    operands: 0,
    flags: [
      'server',
      'key-env',
      'station-public-key',
      'callsign',
      'valid-until',
      'method',
      'out',
      'max-fee-xym',
      'yes',
    ],
  },
  'attest cosign': { operands: 1, flags: ['server', 'key-env', 'yes'] },
  'attest revoke': {
    operands: 0,
    flags: ['server', 'key-env', 'station-public-key', 'callsign', 'effective-from', 'yes', 'max-fee-xym'],
  },
  'attest check': { operands: 1, flags: ['server'] },
  'attestors list': { operands: 0, flags: [] },
  'attestors add': { operands: 1, flags: ['name', 'cutoff-height'] },
  'attestors remove': { operands: 1, flags: [] },
} as const satisfies Record<string, { operands: number; flags: readonly string[] }>;

export type CommandKey = keyof typeof COMMANDS;

function commandKey(command: string | undefined, positional: readonly string[]): CommandKey | undefined {
  const key =
    command === 'attest'
      ? `attest ${positional[0]}`
      : command === 'attestors'
        ? `attestors ${positional[0] ?? 'list'}`
        : command;
  return key !== undefined && Object.hasOwn(COMMANDS, key) ? (key as CommandKey) : undefined;
}

/**
 * Refuses any flag the command (and, for `attest`/`attestors`, its action) does not read, and any
 * positional argument beyond those it takes: a leftover argument is a flag mistyped with one dash or a
 * typographic dash, or a value given to a flag that takes none (`--accept-unverified false`), and
 * ignoring it would run the command without what the user meant. An unknown command or action is
 * left to the command's own usage message.
 */
export function assertKnownArguments(command: string | undefined, positional: readonly string[], flags: object): void {
  const key = commandKey(command, positional);
  if (key === undefined) return;
  const { operands, flags: known } = COMMANDS[key];
  const allowed = new Set<string>(['network', ...known]);
  for (const name of Object.keys(flags)) {
    if (!allowed.has(name)) throw new Error(`--${name} is not an option of ${key}`);
  }
  const given = command === 'attest' || command === 'attestors' ? positional.slice(1) : positional;
  // Too few is left to the command, whose own message names what is missing.
  if (given.length > operands) {
    const booleans = Object.keys(flags).filter((name) => BOOLEAN_FLAGS.has(name));
    throw new Error(
      `${key} takes ${operands === 0 ? 'no' : operands} argument${operands === 1 ? '' : 's'} besides its options, got ${given.length}` +
        (booleans.length > 0 ? ` (${booleans.map((name) => `--${name}`).join(', ')} takes no value)` : ''),
    );
  }
}
