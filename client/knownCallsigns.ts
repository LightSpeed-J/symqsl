import type { DirectoryNetwork } from '../src/directory/callsign.js';
import { readOwnerOnlyFile, recordFilePath, recordOverrideNote, writeOwnerOnlyFile } from './ownerOnlyFile.js';

// The public keys this user has previously accepted for each callsign (trust on first use, design
// study §3.6): a later resolution to a different key is refused (the user must check with the
// station and pass it with --recipient-public-key), since a squatter's or a replaced claim looks
// exactly like a genuine one. Public data only — no keys or secrets.
//
// The file is read and written through `ownerOnlyFile.ts`: refused when others could have written or
// swapped it, written atomically and owner-only.

const FORMAT = 'symqsl-known-callsigns-v1';
const PUBLIC_KEY_PATTERN = /^[0-9A-F]{64}$/;

/**
 * One file per network — a key accepted casually on testnet must never vouch for one on mainnet:
 * `$SYMQSL_KNOWN_CALLSIGNS_FILE.<network>` if that is set, else
 * `$XDG_CONFIG_HOME/symqsl/known-callsigns-<network>.json` (`~/.config` when unset).
 */
export function knownCallsignsPath(network: DirectoryNetwork): string {
  return recordFilePath('SYMQSL_KNOWN_CALLSIGNS_FILE', 'known-callsigns', network);
}

/** See `recordOverrideNote`. */
export function knownCallsignsOverrideNote(network: DirectoryNetwork): string | undefined {
  return recordOverrideNote('SYMQSL_KNOWN_CALLSIGNS_FILE', 'known-callsigns', network);
}

/**
 * Reads the callsign -> public key map; a missing file is empty. A corrupt file, or one that others
 * could have written or swapped (a symlink, not owned by this user, group/world-writable, or in a
 * folder like that), is an error: pre-seeded keys would turn a substituted key into "the same key
 * you accepted before". The checks are made on the opened descriptor, so the file can't be
 * replaced between check and read.
 */
export function loadKnownCallsigns(path: string): Map<string, string> {
  const text = readOwnerOnlyFile(path);
  if (text === undefined) return new Map();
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
  writeOwnerOnlyFile(
    path,
    `${JSON.stringify({ format: FORMAT, callsigns: Object.fromEntries([...known].sort()) }, null, 2)}\n`,
  );
}
