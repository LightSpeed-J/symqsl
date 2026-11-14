import { randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { DirectoryNetwork } from '../src/directory/callsign.js';

// The public keys this user has previously accepted for each callsign (trust on first use, design
// study §3.6): a later resolution to a different key is refused (the user must check with the
// station and pass it with --recipient-public-key), since a squatter's or a replaced claim looks
// exactly like a genuine one. Public data only — no keys or secrets.
//
// The ownership/permission checks below rely on POSIX semantics; on Windows there is no
// `process.getuid` and the mode bits mean little, so they only refuse symlinks there.

const FORMAT = 'symqsl-known-callsigns-v1';
const PUBLIC_KEY_PATTERN = /^[0-9A-F]{64}$/;

/**
 * One file per network — a key accepted casually on testnet must never vouch for one on mainnet:
 * `$SYMQSL_KNOWN_CALLSIGNS_FILE.<network>` if that is set, else
 * `$XDG_CONFIG_HOME/symqsl/known-callsigns-<network>.json` (`~/.config` when unset).
 */
export function knownCallsignsPath(network: DirectoryNetwork): string {
  const override = process.env.SYMQSL_KNOWN_CALLSIGNS_FILE;
  if (override) return `${override}.${network}`;
  // An empty XDG_CONFIG_HOME counts as unset, per the XDG spec.
  const xdg = process.env.XDG_CONFIG_HOME;
  const base = xdg !== undefined && xdg !== '' ? xdg : join(homedir(), '.config');
  return join(base, 'symqsl', `known-callsigns-${network}.json`);
}

function assertSafeFolder(path: string): void {
  let folder;
  try {
    folder = statSync(dirname(path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; // created owner-only (0700) on write
    throw error;
  }
  if (writableByOthers(folder)) {
    throw new Error(`The folder of ${path} is writable by others or not owned by you; refusing to use it`);
  }
}

function writableByOthers(stats: { uid: number; mode: number }): boolean {
  // Windows reports writable files as 0o666 whatever their ACL, and has no getuid: checking there
  // would refuse every file the CLI itself wrote.
  if (process.platform === 'win32') return false;
  const uid = process.getuid?.();
  return (uid !== undefined && stats.uid !== uid) || (stats.mode & 0o022) !== 0;
}

/**
 * Reads the callsign -> public key map; a missing file is empty. A corrupt file, or one that others
 * could have written or swapped (a symlink, not owned by this user, group/world-writable, or in a
 * folder like that), is an error: pre-seeded keys would turn a substituted key into "the same key
 * you accepted before". The checks are made on the opened descriptor, so the file can't be
 * replaced between check and read.
 */
export function loadKnownCallsigns(path: string): Map<string, string> {
  let text: string;
  let fd: number;
  try {
    // O_NOFOLLOW refuses a symlink (ELOOP); it is 0 where unsupported (Windows).
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      // Refuse an unsafe folder now, before anything is sent, rather than after the first write.
      assertSafeFolder(path);
      return new Map();
    }
    if (code === 'ELOOP') throw new Error(`${path} is a symbolic link; refusing to trust it`, { cause: error });
    throw error;
  }
  try {
    const stats = fstatSync(fd);
    if (!stats.isFile() || writableByOthers(stats) || writableByOthers(statSync(dirname(path)))) {
      throw new Error(`${path} (or its folder) is writable by others or not owned by you; refusing to trust it`);
    }
    text = readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
  // Any JSON value: `?.` covers null, and a primitive simply has no `format` property.
  let parsed: { format?: unknown; callsigns?: unknown } | null;
  try {
    parsed = JSON.parse(text) as { format?: unknown; callsigns?: unknown } | null;
  } catch {
    throw new Error(`${path} is not valid JSON; move it aside to start over`);
  }
  if (parsed?.format !== FORMAT || typeof parsed.callsigns !== 'object' || parsed.callsigns === null) {
    throw new Error(`${path} is not a ${FORMAT} file; move it aside to start over`);
  }
  const known = new Map<string, string>();
  for (const [callsign, publicKey] of Object.entries(parsed.callsigns)) {
    if (typeof publicKey !== 'string' || !PUBLIC_KEY_PATTERN.test(publicKey)) {
      throw new Error(`${path} has an invalid entry for ${callsign}; move it aside to start over`);
    }
    known.set(callsign, publicKey);
  }
  return known;
}

/**
 * Records `publicKey` as the accepted key for `callsign` (written atomically, owner-only). Two
 * concurrent runs may lose one update; the worst case is a later prompt for an already accepted key.
 */
export function rememberCallsign(path: string, callsign: string, publicKey: string): void {
  const known = loadKnownCallsigns(path);
  known.set(callsign, publicKey.toUpperCase());
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomBytes(8).toString('hex')}.tmp`;
  writeFileSync(
    temporary,
    `${JSON.stringify({ format: FORMAT, callsigns: Object.fromEntries([...known].sort()) }, null, 2)}\n`,
    { mode: 0o600, flag: 'wx' },
  );
  renameSync(temporary, path);
}
