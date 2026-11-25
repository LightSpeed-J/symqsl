// `outbox`: the cards this user has sent, with their server-reported states and when to check them
// (TODO-059), without printing or changing the record file (TODO-066).
import { getQslCard, SymqslApiError } from '../apiClient.js';
import { suggestedCheckTimes } from '../approvalNotice.js';
import { loadOutbox, outboxPath, prunable, type CardState } from '../outbox.js';
import { assertFreshCheck, type CheckedServer } from './common.js';

export interface OutboxRow {
  id: string;
  toCallsign?: string;
  state: CardState;
  approvalDeadlineUtc: string;
  nextCheckUtc?: string;
}

export interface OutboxReading {
  /** The record file read (the network's outbox). */
  path: string;
  rows: OutboxRow[];
  /** The IDs `outbox --prune` would remove: settled as the server reports them. */
  settled: Set<string>;
}

/** Reads the user's record of sent cards for the server's network and asks the server about each. */
export async function readOutbox(server: CheckedServer, now: Date = new Date()): Promise<OutboxReading> {
  assertFreshCheck(server);
  const path = outboxPath(server.network);
  const rows: OutboxRow[] = [];
  const settled = new Set<string>();
  for (const entry of loadOutbox(path)) {
    let state: CardState;
    try {
      const card = await getQslCard(server.serverUrl, entry.id);
      state =
        card.state === 'awaiting_approval' || card.state === 'approved' || card.state === 'rejected_or_expired'
          ? card.state
          : 'unknown';
    } catch (error) {
      state = error instanceof SymqslApiError && error.status === 404 ? 'not_found' : 'unknown';
    }
    const deadline = new Date(entry.approvalDeadlineUtc);
    const nextCheck = suggestedCheckTimes(new Date(entry.sentAtUtc), deadline).find(
      (time) => time.getTime() > now.getTime(),
    );
    rows.push({
      id: entry.id,
      ...(entry.toCallsign ? { toCallsign: entry.toCallsign } : {}),
      state,
      approvalDeadlineUtc: entry.approvalDeadlineUtc,
      ...(state === 'awaiting_approval' && nextCheck ? { nextCheckUtc: nextCheck.toISOString() } : {}),
    });
    if (prunable(entry, state, now)) settled.add(entry.id);
  }
  return { path, rows, settled };
}
