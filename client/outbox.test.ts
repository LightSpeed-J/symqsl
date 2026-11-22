import { chmodSync, mkdtempSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  loadOutbox,
  outboxPath,
  parseOutbox,
  prunable,
  recordSentCard,
  removeFromOutbox,
  saveOutbox,
  type OutboxEntry,
} from './outbox.js';

const ID = 'AB'.repeat(32);
const entry: OutboxEntry = {
  id: ID,
  approvalDeadlineUtc: '2026-11-24T01:57:00.000Z',
  sentAtUtc: '2026-11-22T02:57:00.000Z',
  toCallsign: 'JA2YYY',
};

function tempPath(): string {
  return join(mkdtempSync(join(tmpdir(), 'symqsl-outbox-')), 'outbox.json');
}

describe('outbox (TODO-059)', () => {
  it('is empty when the file does not exist, and records sent cards owner-only', () => {
    const path = tempPath();
    expect(loadOutbox(path)).toEqual([]);
    recordSentCard(path, { ...entry, id: ID.toLowerCase() });
    expect(loadOutbox(path)).toEqual([entry]);
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it('replaces the entry of a resubmitted card instead of adding a second one', () => {
    const path = tempPath();
    recordSentCard(path, entry);
    recordSentCard(path, { ...entry, sentAtUtc: '2026-11-22T03:00:00.000Z' });
    expect(loadOutbox(path)).toHaveLength(1);
    expect(loadOutbox(path)[0].sentAtUtc).toBe('2026-11-22T03:00:00.000Z');
  });

  it('stores times canonically and refuses a record it could not read back', () => {
    const path = tempPath();
    recordSentCard(path, { ...entry, approvalDeadlineUtc: '2026-11-24T01:57:00+00:00' });
    expect(loadOutbox(path)[0].approvalDeadlineUtc).toBe('2026-11-24T01:57:00.000Z');
    expect(() => recordSentCard(path, { ...entry, id: 'CD'.repeat(32), sentAtUtc: 'not a date' })).toThrow(
      'not in the expected form',
    );
    expect(loadOutbox(path)).toHaveLength(1); // still readable
  });

  it('removes only the given IDs, keeping a card recorded meanwhile', () => {
    const path = tempPath();
    recordSentCard(path, entry);
    const other = { ...entry, id: 'CD'.repeat(32) };
    recordSentCard(path, other);
    removeFromOutbox(path, new Set([ID]));
    expect(loadOutbox(path)).toEqual([other]);
  });

  it('keeps the toCallsign create recorded when a resubmit replaces the entry', () => {
    const path = tempPath();
    recordSentCard(path, entry);
    recordSentCard(path, { id: ID, approvalDeadlineUtc: entry.approvalDeadlineUtc, sentAtUtc: entry.sentAtUtc });
    expect(loadOutbox(path)[0].toCallsign).toBe('JA2YYY');
  });

  it('leaves out a toCallsign that is not a plain callsign', () => {
    const path = tempPath();
    recordSentCard(path, { ...entry, toCallsign: 'JA2YYY‮' });
    expect(loadOutbox(path)[0].toCallsign).toBeUndefined();
  });

  it('refuses a malformed file, a symlink, or one others can write', () => {
    expect(() => parseOutbox('{"format":"symqsl-outbox-v1","cards":[{"id":"x"}]}', 'f')).toThrow('invalid entry');
    expect(() => parseOutbox('[]', 'f')).toThrow('not a symqsl-outbox-v1 file');
    const path = tempPath();
    saveOutbox(path, [entry]);
    const link = `${path}.link`;
    symlinkSync(path, link);
    expect(() => loadOutbox(link)).toThrow('symbolic link');
    if (process.platform !== 'win32') {
      chmodSync(path, 0o666);
      expect(() => loadOutbox(path)).toThrow('writable by others');
    }
  });

  it('uses one file per network under the override', () => {
    process.env.SYMQSL_OUTBOX_FILE = '/tmp/x';
    try {
      expect(outboxPath('mainnet')).toBe('/tmp/x.mainnet');
    } finally {
      delete process.env.SYMQSL_OUTBOX_FILE;
    }
  });

  it('prunes only settled cards', () => {
    const before = new Date('2026-11-23T00:00:00Z');
    const after = new Date('2026-11-25T00:00:00Z');
    expect(prunable(entry, 'approved', before)).toBe(true);
    expect(prunable(entry, 'awaiting_approval', after)).toBe(false);
    expect(prunable(entry, 'rejected_or_expired', before)).toBe(false);
    expect(prunable(entry, 'rejected_or_expired', after)).toBe(true);
    expect(prunable(entry, 'not_found', after)).toBe(true);
    expect(prunable(entry, 'unknown', after)).toBe(false);
  });

  it('reads an empty outbox file written by hand', () => {
    const path = tempPath();
    writeFileSync(path, '{"format":"symqsl-outbox-v1","cards":[]}', { mode: 0o600 });
    expect(loadOutbox(path)).toEqual([]);
  });
});
