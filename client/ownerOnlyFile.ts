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
import { homedir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import type { DirectoryNetwork } from '../src/directory/callsign.js';
import { quoted } from './displaySafe.js';

// The CLI's small local record files (accepted callsign keys, sent cards): read only when nobody
// else could have written or swapped them, written atomically and owner-only. Shared so every
// record gets the same protection.
//
// The ownership/permission checks rely on POSIX semantics; on Windows there is no `process.getuid`
// and the mode bits mean little, so they only refuse symlinks there.

/**
 * One file per network, so a testnet record never vouches for anything on mainnet:
 * `$<overrideEnv>.<network>` if that is set, else `$XDG_CONFIG_HOME/symqsl/<baseName>-<network>.json`
 * (`~/.config` when unset or empty).
 */
export function recordFilePath(overrideEnv: string, baseName: string, network: DirectoryNetwork): string {
  const override = process.env[overrideEnv];
  if (override) return `${override}.${network}`;
  // An empty XDG_CONFIG_HOME counts as unset, per the XDG spec.
  const xdg = process.env.XDG_CONFIG_HOME;
  const base = xdg !== undefined && xdg !== '' ? xdg : join(homedir(), '.config');
  return join(base, 'symqsl', `${baseName}-${network}.json`);
}

/** The account's own home folder, whatever `$HOME` says; `$HOME`'s if the account has no entry. */
function accountHome(): string {
  try {
    return userInfo().homedir;
  } catch {
    return homedir(); // e.g. a container running as a user ID that has no account
  }
}

/**
 * A note when the environment moves a record file away from its usual place, or `undefined`: a
 * variable put in front of a command could otherwise hide the keys the user accepted, or bring in
 * other attestors, without a sign of it (TODO-067).
 */
export function recordOverrideNote(
  overrideEnv: string,
  baseName: string,
  network: DirectoryNetwork,
): string | undefined {
  const path = recordFilePath(overrideEnv, baseName, network);
  if (path === join(accountHome(), '.config', 'symqsl', `${baseName}-${network}.json`)) return undefined;
  const home = process.platform === 'win32' ? 'USERPROFILE' : 'HOME';
  const variable = process.env[overrideEnv] ? overrideEnv : process.env.XDG_CONFIG_HOME ? 'XDG_CONFIG_HOME' : home;
  return `NOTE: using ${quoted(path)} for your ${baseName.replace('-', ' ')} (${variable} is set).`;
}

function writableByOthers(stats: { uid: number; mode: number }): boolean {
  // Windows reports writable files as 0o666 whatever their ACL, and has no getuid: checking there
  // would refuse every file the CLI itself wrote.
  if (process.platform === 'win32') return false;
  const uid = process.getuid?.();
  return (uid !== undefined && stats.uid !== uid) || (stats.mode & 0o022) !== 0;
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

/**
 * The file's text, or `undefined` when it doesn't exist. A file that others could have written or
 * swapped (a symlink, not owned by this user, group/world-writable, or in a folder like that) is an
 * error. The checks are made on the opened descriptor, so the file can't be replaced between check
 * and read; a missing file's folder is checked too, so an unsafe one is refused before anything is
 * sent rather than after the first write.
 */
export function readOwnerOnlyFile(path: string): string | undefined {
  let fd: number;
  try {
    // O_NOFOLLOW refuses a symlink (ELOOP); it is 0 where unsupported (Windows).
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      assertSafeFolder(path);
      return undefined;
    }
    if (code === 'ELOOP') throw new Error(`${path} is a symbolic link; refusing to trust it`, { cause: error });
    throw error;
  }
  try {
    const stats = fstatSync(fd);
    if (!stats.isFile() || writableByOthers(stats) || writableByOthers(statSync(dirname(path)))) {
      throw new Error(`${path} (or its folder) is writable by others or not owned by you; refusing to trust it`);
    }
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

/**
 * Replaces the file with `text`, atomically (a temporary file renamed over it) and owner-only, its
 * folder created owner-only if missing. Two concurrent writers may lose one update.
 */
export function writeOwnerOnlyFile(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomBytes(8).toString('hex')}.tmp`;
  writeFileSync(temporary, text, { mode: 0o600, flag: 'wx' });
  renameSync(temporary, path);
}
