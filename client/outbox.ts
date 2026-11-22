import type { DirectoryNetwork } from '../src/directory/callsign.js';
import { readOwnerOnlyFile, recordFilePath, writeOwnerOnlyFile } from './ownerOnlyFile.js';

// The cards this user has sent and not yet cleared (TODO-059): `create` and `resubmit` add one
// after a successful send, `outbox` shows their states and deadlines, `outbox --prune` drops the
// settled ones. Without it the card ID lived only in create's output, so following the deadline
// rule (check halfway and 3h before) depended on the user keeping that output. Public data only —
// IDs, deadlines and the contacted station's callsign, no keys or signatures.

const FORMAT = 'symqsl-outbox-v1';
const ID_PATTERN = /^[0-9A-F]{64}$/;
const UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
// A callsign as written on a card (portable designators allowed), only for display.
const CALLSIGN_PATTERN = /^[A-Z0-9/]{1,32}$/;

export interface OutboxEntry {
  /** The card ID (aggregate transaction hash), 64 uppercase hex digits. */
  id: string;
  /** The approval deadline signed into the card, ISO 8601 UTC. */
  approvalDeadlineUtc: string;
  /** When the card was sent, ISO 8601 UTC. */
  sentAtUtc: string;
  /** The contacted station's callsign as on the card, when it is a plain callsign. */
  toCallsign?: string;
}

/** `$SYMQSL_OUTBOX_FILE.<network>`, else `$XDG_CONFIG_HOME/symqsl/outbox-<network>.json`. */
export function outboxPath(network: DirectoryNetwork): string {
  return recordFilePath('SYMQSL_OUTBOX_FILE', 'outbox', network);
}

function isEntry(value: unknown): value is OutboxEntry {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.id === 'string' &&
    ID_PATTERN.test(entry.id) &&
    typeof entry.approvalDeadlineUtc === 'string' &&
    UTC_PATTERN.test(entry.approvalDeadlineUtc) &&
    typeof entry.sentAtUtc === 'string' &&
    UTC_PATTERN.test(entry.sentAtUtc) &&
    (entry.toCallsign === undefined ||
      (typeof entry.toCallsign === 'string' && CALLSIGN_PATTERN.test(entry.toCallsign)))
  );
}

/** Parses an outbox file's text; anything else is an error naming the file. */
export function parseOutbox(text: string, path: string): OutboxEntry[] {
  let parsed: { format?: unknown; cards?: unknown } | null;
  try {
    parsed = JSON.parse(text) as { format?: unknown; cards?: unknown } | null;
  } catch {
    throw new Error(`${path} is not valid JSON; move it aside to start over`);
  }
  if (parsed?.format !== FORMAT || !Array.isArray(parsed.cards)) {
    throw new Error(`${path} is not a ${FORMAT} file; move it aside to start over`);
  }
  const cards: unknown[] = parsed.cards;
  if (!cards.every(isEntry)) throw new Error(`${path} has an invalid entry; move it aside to start over`);
  return cards;
}

export function serializeOutbox(entries: readonly OutboxEntry[]): string {
  return `${JSON.stringify({ format: FORMAT, cards: entries }, null, 2)}\n`;
}

/** The recorded cards, oldest first; a missing file is empty. */
export function loadOutbox(path: string): OutboxEntry[] {
  const text = readOwnerOnlyFile(path);
  return text === undefined ? [] : parseOutbox(text, path);
}

/**
 * Adds (or, for the same ID — a resubmit — replaces) a sent card. The times are stored in canonical
 * ISO form; an entry that still isn't valid is refused, so one bad record (e.g. from a hand-edited
 * submission file) can't make the whole outbox unreadable.
 */
export function recordSentCard(path: string, entry: OutboxEntry): void {
  const id = entry.id.toUpperCase();
  const record: OutboxEntry = {
    id,
    approvalDeadlineUtc: canonicalUtc(entry.approvalDeadlineUtc),
    sentAtUtc: canonicalUtc(entry.sentAtUtc),
  };
  if (entry.toCallsign !== undefined && CALLSIGN_PATTERN.test(entry.toCallsign)) record.toCallsign = entry.toCallsign;
  if (!isEntry(record)) throw new Error('the card ID or its times are not in the expected form');
  const entries = loadOutbox(path);
  // A resubmit knows no callsign: keep the one create recorded.
  const previous = entries.find((existing) => existing.id === id);
  if (record.toCallsign === undefined && previous?.toCallsign !== undefined) record.toCallsign = previous.toCallsign;
  saveOutbox(path, [...entries.filter((existing) => existing.id !== id), record]);
}

/** `text` as `toISOString()` gives it, or as it is when it isn't a date (then refused by `isEntry`). */
function canonicalUtc(text: string): string {
  // Only a time with an explicit zone: without one, Date.parse would read it as local time.
  if (!/(?:Z|[+-]\d{2}:\d{2})$/.test(text)) return text;
  const time = Date.parse(text);
  return Number.isNaN(time) ? text : new Date(time).toISOString();
}

/**
 * Removes the cards with these IDs, re-reading the file first, so a card another `create` recorded
 * meanwhile is kept.
 */
export function removeFromOutbox(path: string, ids: ReadonlySet<string>): void {
  saveOutbox(
    path,
    loadOutbox(path).filter((entry) => !ids.has(entry.id)),
  );
}

/** Rewrites the outbox with exactly `entries`. */
export function saveOutbox(path: string, entries: readonly OutboxEntry[]): void {
  writeOwnerOnlyFile(path, serializeOutbox(entries));
}

/** What `outbox` learned about one card (from the server; `error` when it could not be read). */
export type CardState = 'awaiting_approval' | 'approved' | 'rejected_or_expired' | 'not_found' | 'unknown';

/**
 * Whether `outbox --prune` may drop a card: approved, or past its deadline and no longer awaiting
 * approval (refused, expired, or no longer known to the node). A card whose state could not be read
 * is kept. The state comes from the server; a false "approved" only drops a reminder, and `get`
 * through another server can still check the card.
 */
export function prunable(entry: OutboxEntry, state: CardState, now: Date): boolean {
  if (state === 'approved') return true;
  const pastDeadline = new Date(entry.approvalDeadlineUtc).getTime() < now.getTime();
  return pastDeadline && (state === 'rejected_or_expired' || state === 'not_found');
}
