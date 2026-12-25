import type { DirectoryNetwork } from '../src/directory/callsign.js';
import type { TrustedAttestor } from './attestationJudgment.js';
import { readOwnerOnlyFile, recordFilePath, recordOverrideNote, writeOwnerOnlyFile } from './ownerOnlyFile.js';

// The attestors this user trusts (TODO-023, design study §3.1/§3.4): who may make a callsign
// mapping "attested" is the user's choice, never the server's. One file per network, read and
// written through `ownerOnlyFile.ts` — a key slipped into it would make a forged mapping look
// attested, so a file others could have written is refused.

const FORMAT = 'symqsl-trusted-attestors-v1';
const PUBLIC_KEY = /^[0-9A-F]{64}$/;
/** A display name: printable ASCII, 1-40 characters. */
export const ATTESTOR_NAME = /^[\x20-\x7e]{1,40}$/;

/** `$SYMQSL_TRUSTED_ATTESTORS_FILE.<network>`, else `$XDG_CONFIG_HOME/symqsl/trusted-attestors-<network>.json`. */
export function trustedAttestorsPath(network: DirectoryNetwork): string {
  return recordFilePath('SYMQSL_TRUSTED_ATTESTORS_FILE', 'trusted-attestors', network);
}

/** See `recordOverrideNote`. */
export function trustedAttestorsOverrideNote(network: DirectoryNetwork): string | undefined {
  return recordOverrideNote('SYMQSL_TRUSTED_ATTESTORS_FILE', 'trusted-attestors', network);
}

interface StoredAttestor {
  publicKey: string;
  name: string;
  cutoffHeight?: string;
}

function isStored(value: unknown): value is StoredAttestor {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.publicKey === 'string' &&
    PUBLIC_KEY.test(entry.publicKey) &&
    typeof entry.name === 'string' &&
    ATTESTOR_NAME.test(entry.name) &&
    (entry.cutoffHeight === undefined ||
      (typeof entry.cutoffHeight === 'string' && /^\d{1,20}$/.test(entry.cutoffHeight)))
  );
}

/** The trusted attestors; a missing file is none. A malformed file is an error naming it. */
export function loadTrustedAttestors(path: string): TrustedAttestor[] {
  const text = readOwnerOnlyFile(path);
  if (text === undefined) return [];
  let parsed: { format?: unknown; attestors?: unknown } | null;
  try {
    parsed = JSON.parse(text) as { format?: unknown; attestors?: unknown } | null;
  } catch {
    throw new Error(`${path} is not valid JSON; move it aside to start over`);
  }
  if (parsed?.format !== FORMAT || !Array.isArray(parsed.attestors)) {
    throw new Error(`${path} is not a ${FORMAT} file; move it aside to start over`);
  }
  const entries: unknown[] = parsed.attestors;
  if (!entries.every(isStored)) throw new Error(`${path} has an invalid entry; move it aside to start over`);
  return entries.map((entry) => ({
    publicKey: entry.publicKey,
    name: entry.name,
    ...(entry.cutoffHeight === undefined ? {} : { cutoffHeight: BigInt(entry.cutoffHeight) }),
  }));
}

function save(path: string, attestors: readonly TrustedAttestor[]): void {
  const stored: StoredAttestor[] = attestors.map((attestor) => ({
    publicKey: attestor.publicKey,
    name: attestor.name,
    ...(attestor.cutoffHeight === undefined ? {} : { cutoffHeight: attestor.cutoffHeight.toString() }),
  }));
  writeOwnerOnlyFile(path, `${JSON.stringify({ format: FORMAT, attestors: stored }, null, 2)}\n`);
}

/** The attestor as it would be stored (uppercase key); throws if the key or the name is malformed. */
export function checkedAttestor(attestor: TrustedAttestor): TrustedAttestor {
  const publicKey = attestor.publicKey.toUpperCase();
  if (!PUBLIC_KEY.test(publicKey)) throw new Error('the attestor public key must be 64 hex digits');
  if (!ATTESTOR_NAME.test(attestor.name)) throw new Error('the attestor name must be 1-40 printable ASCII characters');
  return { ...attestor, publicKey };
}

/** Adds an attestor, or updates the name and cutoff of one already trusted. */
export function trustAttestor(path: string, attestor: TrustedAttestor): void {
  const checked = checkedAttestor(attestor);
  const others = loadTrustedAttestors(path).filter((existing) => existing.publicKey !== checked.publicKey);
  save(path, [...others, checked]);
}

/** Stops trusting an attestor; returns whether it was trusted. */
export function distrustAttestor(path: string, publicKey: string): boolean {
  const attestors = loadTrustedAttestors(path);
  const kept = attestors.filter((existing) => existing.publicKey !== publicKey.toUpperCase());
  if (kept.length === attestors.length) return false;
  save(path, kept);
  return true;
}
