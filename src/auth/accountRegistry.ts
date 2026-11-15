import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { registrationChallengeMessage } from '../http/signatureBase.js';
import { verifyEd25519 } from './ed25519.js';

// No CHECK constraints on `tier`/`status`: the documented revoke mechanism for this registry is an
// operator directly editing this SQLite file (no self-service/admin revoke API is in scope — see
// docs/external-design/external-design.md §3.7), which a restrictive CHECK would fight.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS accounts (
  public_key   TEXT PRIMARY KEY,
  tier         TEXT NOT NULL DEFAULT 'free',
  status       TEXT NOT NULL DEFAULT 'active',
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS registration_challenges (
  challenge_id TEXT PRIMARY KEY,
  public_key   TEXT NOT NULL,
  nonce        TEXT NOT NULL,
  expires_at   TEXT NOT NULL,
  consumed_at  TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_registration_challenges_public_key ON registration_challenges(public_key);
`;

export interface CreateChallengeResult {
  challengeId: string;
  nonce: string;
  expiresAt: string;
}

export type ConfirmResult =
  | { kind: 'not_found' }
  | { kind: 'expired' }
  | { kind: 'invalid_signature' }
  | { kind: 'ok'; publicKey: string; tier: string; status: string };

export interface AccountRegistry {
  /** Issues a fresh registration challenge, or `'already_active'` if the key is already registered. */
  createChallenge(publicKeyHex: string): CreateChallengeResult | 'already_active';
  /** Verifies `signatureHex` over the challenge's nonce and activates the account on first success. */
  confirmChallenge(challengeId: string, signatureHex: string): ConfirmResult;
  close(): void;
}

interface AccountRow {
  public_key: string;
  tier: string;
  status: string;
}

interface ChallengeRow {
  challenge_id: string;
  public_key: string;
  nonce: string;
  expires_at: string;
  consumed_at: string | null;
}

export function createAccountRegistry(
  dbPath: string,
  challengeExpirySeconds: number,
  now: () => Date = () => new Date(),
): AccountRegistry {
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(SCHEMA);

  const findActiveAccount = db.prepare(`SELECT * FROM accounts WHERE public_key = ? AND status = 'active'`);
  // Expired, never-confirmed challenges are pure clutter (they can never be confirmed — see
  // confirmChallenge's expiry check below) and nothing else ever deletes them, so unlike the
  // in-memory nonce cache/rate limiter, an unbounded POST /accounts stream would otherwise grow
  // this table (and the SQLite file) forever, surviving restarts (security-critic finding, TODO-028
  // round 1, High). Swept opportunistically on every createChallenge call rather than run as a
  // separate background job, keeping the registry free of timers/scheduling.
  const deleteExpiredChallenges = db.prepare(
    'DELETE FROM registration_challenges WHERE consumed_at IS NULL AND expires_at < ?',
  );
  const insertChallenge = db.prepare(
    'INSERT INTO registration_challenges (challenge_id, public_key, nonce, expires_at) VALUES (?, ?, ?, ?)',
  );
  const findChallenge = db.prepare('SELECT * FROM registration_challenges WHERE challenge_id = ?');
  const consumeChallenge = db.prepare('UPDATE registration_challenges SET consumed_at = ? WHERE challenge_id = ?');
  const upsertAccount = db.prepare(
    "INSERT OR IGNORE INTO accounts (public_key, tier, status) VALUES (?, 'free', 'active')",
  );
  const findAccount = db.prepare('SELECT * FROM accounts WHERE public_key = ?');

  return {
    createChallenge(publicKeyHex) {
      deleteExpiredChallenges.run(now().toISOString());
      if (findActiveAccount.get(publicKeyHex)) return 'already_active';

      const challengeId = randomBytes(16).toString('hex');
      const nonce = randomBytes(32).toString('hex');
      const expiresAt = new Date(now().getTime() + challengeExpirySeconds * 1000).toISOString();
      insertChallenge.run(challengeId, publicKeyHex, nonce, expiresAt);
      return { challengeId, nonce, expiresAt };
    },

    confirmChallenge(challengeId, signatureHex) {
      const row = findChallenge.get(challengeId) as ChallengeRow | undefined;
      if (!row) return { kind: 'not_found' };

      const signatureBytes = /^[0-9a-fA-F]{128}$/.test(signatureHex)
        ? Buffer.from(signatureHex, 'hex')
        : Buffer.alloc(0);
      const signatureValid = verifyEd25519(
        row.public_key,
        new TextEncoder().encode(registrationChallengeMessage({ challengeId: row.challenge_id, nonce: row.nonce })),
        signatureBytes,
      );

      if (row.consumed_at !== null) {
        // Idempotent re-confirmation of an already-active account (external-design.md §3.7): the
        // only path back out of the default "already consumed -> not found" rule.
        const account = findAccount.get(row.public_key) as AccountRow | undefined;
        if (signatureValid && account?.status === 'active') {
          return { kind: 'ok', publicKey: account.public_key, tier: account.tier, status: account.status };
        }
        return { kind: 'not_found' };
      }

      if (now().toISOString() > row.expires_at) return { kind: 'expired' };
      if (!signatureValid) return { kind: 'invalid_signature' };

      upsertAccount.run(row.public_key);
      consumeChallenge.run(now().toISOString(), challengeId);
      const account = findAccount.get(row.public_key) as AccountRow | undefined;
      if (!account) throw new Error('account row missing immediately after insert');
      return { kind: 'ok', publicKey: account.public_key, tier: account.tier, status: account.status };
    },

    close() {
      db.close();
    },
  };
}
