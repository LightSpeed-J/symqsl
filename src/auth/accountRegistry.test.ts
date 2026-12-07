import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { registrationChallengeMessage } from '../http/signatureBase.js';
import { createAccountRegistry } from './accountRegistry.js';

function generateKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyHex = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');
  return { publicKeyHex, privateKey };
}

function sign(privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'], message: string): string {
  return cryptoSign(null, Buffer.from(message), privateKey).toString('hex');
}

const tempDirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'symqsl-registry-'));
  tempDirs.push(dir);
  return dir;
}
// Removed even when an assertion fails partway through a test.
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('createAccountRegistry', () => {
  it('runs the full register -> confirm lifecycle', () => {
    const registry = createAccountRegistry(':memory:', 300);
    const { publicKeyHex, privateKey } = generateKeyPair();

    const challenge = registry.createChallenge(publicKeyHex);
    if (typeof challenge === 'string') throw new Error('unexpected');
    expect(challenge.challengeId).toMatch(/^[0-9a-f]{32}$/);
    expect(challenge.nonce).toMatch(/^[0-9a-f]{64}$/);

    const signature = sign(privateKey, registrationChallengeMessage(challenge));
    const result = registry.confirmChallenge(challenge.challengeId, signature);
    expect(result).toEqual({ kind: 'ok', publicKey: publicKeyHex, tier: 'free', status: 'active' });

    registry.close();
  });

  it('returns "already_active" when registering an already-active public key again', () => {
    const registry = createAccountRegistry(':memory:', 300);
    const { publicKeyHex, privateKey } = generateKeyPair();

    const first = registry.createChallenge(publicKeyHex);
    if (typeof first === 'string') throw new Error('unexpected');
    registry.confirmChallenge(first.challengeId, sign(privateKey, registrationChallengeMessage(first)));

    expect(registry.createChallenge(publicKeyHex)).toBe('already_active');
    registry.close();
  });

  it('confirmChallenge returns not_found for an unknown challenge id', () => {
    const registry = createAccountRegistry(':memory:', 300);
    expect(registry.confirmChallenge('deadbeef', '00'.repeat(64))).toEqual({ kind: 'not_found' });
    registry.close();
  });

  it('confirmChallenge returns expired once the expiry time has passed', () => {
    let currentTime = new Date('2026-01-01T00:00:00.000Z');
    const registry = createAccountRegistry(':memory:', 300, { now: () => currentTime });
    const { publicKeyHex, privateKey } = generateKeyPair();

    const challenge = registry.createChallenge(publicKeyHex);
    if (typeof challenge === 'string') throw new Error('unexpected');

    currentTime = new Date('2026-01-01T00:05:01.000Z'); // 301s later, past the 300s expiry
    const result = registry.confirmChallenge(
      challenge.challengeId,
      sign(privateKey, registrationChallengeMessage(challenge)),
    );
    expect(result).toEqual({ kind: 'expired' });
    registry.close();
  });

  it('confirmChallenge returns invalid_signature for a fresh challenge signed with the wrong key', () => {
    const registry = createAccountRegistry(':memory:', 300);
    const { publicKeyHex } = generateKeyPair();
    const { privateKey: wrongPrivateKey } = generateKeyPair();

    const challenge = registry.createChallenge(publicKeyHex);
    if (typeof challenge === 'string') throw new Error('unexpected');

    const result = registry.confirmChallenge(
      challenge.challengeId,
      sign(wrongPrivateKey, registrationChallengeMessage(challenge)),
    );
    expect(result).toEqual({ kind: 'invalid_signature' });
    registry.close();
  });

  it('re-confirming an already-consumed challenge with a valid signature is idempotent', () => {
    const registry = createAccountRegistry(':memory:', 300);
    const { publicKeyHex, privateKey } = generateKeyPair();

    const challenge = registry.createChallenge(publicKeyHex);
    if (typeof challenge === 'string') throw new Error('unexpected');
    const signature = sign(privateKey, registrationChallengeMessage(challenge));

    const first = registry.confirmChallenge(challenge.challengeId, signature);
    const second = registry.confirmChallenge(challenge.challengeId, signature);
    expect(second).toEqual(first);
    registry.close();
  });

  it('ends re-confirmation at the challenge expiry and then sweeps the consumed row too', () => {
    let nowMs = Date.parse('2026-12-07T00:00:00Z');
    const dir = tempDir();
    const dbPath = join(dir, 'accounts.sqlite');
    const registry = createAccountRegistry(dbPath, 300, { now: () => new Date(nowMs) });
    const countRows = () => {
      const reader = new DatabaseSync(dbPath, { readOnly: true });
      const { n } = reader.prepare('SELECT COUNT(*) AS n FROM registration_challenges').get() as { n: number };
      reader.close();
      return n;
    };
    const { publicKeyHex, privateKey } = generateKeyPair();
    const challenge = registry.createChallenge(publicKeyHex);
    if (typeof challenge === 'string') throw new Error('unexpected');
    const signature = sign(privateKey, registrationChallengeMessage(challenge));
    expect(registry.confirmChallenge(challenge.challengeId, signature).kind).toBe('ok');

    nowMs += 301_000; // past the expiry, before any sweep
    expect(registry.confirmChallenge(challenge.challengeId, signature)).toEqual({ kind: 'not_found' });
    expect(countRows()).toBe(1);
    expect(registry.createChallenge(generateKeyPair().publicKeyHex)).not.toBe('already_active'); // sweeps
    expect(countRows()).toBe(1); // the consumed row went; only the new challenge is left
    expect(registry.confirmChallenge(challenge.challengeId, signature)).toEqual({ kind: 'not_found' });
    expect(registry.createChallenge(publicKeyHex)).toBe('already_active'); // the account itself stays
    registry.close();
  });

  it('creates no account past maxAccounts, counting accounts already in the file', () => {
    const dir = tempDir();
    const dbPath = join(dir, 'accounts.sqlite');
    const register = (registry: ReturnType<typeof createAccountRegistry>) => {
      const { publicKeyHex, privateKey } = generateKeyPair();
      const challenge = registry.createChallenge(publicKeyHex);
      if (challenge === 'already_active' || challenge === 'full') return challenge;
      return registry.confirmChallenge(challenge.challengeId, sign(privateKey, registrationChallengeMessage(challenge)))
        .kind;
    };
    const first = createAccountRegistry(dbPath, 300, { maxAccounts: 2 });
    expect(register(first)).toBe('ok');
    first.close();

    const second = createAccountRegistry(dbPath, 300, { maxAccounts: 2 });
    // Two challenges issued while one slot is left: only the first confirmation gets it.
    const a = generateKeyPair();
    const b = generateKeyPair();
    const challengeA = second.createChallenge(a.publicKeyHex);
    const challengeB = second.createChallenge(b.publicKeyHex);
    if (typeof challengeA === 'string' || typeof challengeB === 'string') throw new Error('unexpected');
    expect(
      second.confirmChallenge(challengeA.challengeId, sign(a.privateKey, registrationChallengeMessage(challengeA)))
        .kind,
    ).toBe('ok');
    expect(
      second.confirmChallenge(challengeB.challengeId, sign(b.privateKey, registrationChallengeMessage(challengeB)))
        .kind,
    ).toBe('full');
    expect(register(second)).toBe('full');

    // A key whose account row exists but is not active (set by the operator) takes no new slot, so
    // it still gets a challenge at the cap.
    const suspended = generateKeyPair();
    const editor = new DatabaseSync(dbPath);
    editor.prepare("INSERT INTO accounts (public_key, status) VALUES (?, 'suspended')").run(suspended.publicKeyHex);
    expect(typeof second.createChallenge(suspended.publicKeyHex)).toBe('object');
    editor.prepare('DELETE FROM accounts WHERE public_key = ?').run(suspended.publicKeyHex);
    editor.close();

    // An operator deletes an account while the server runs: the next request at the cap recounts.
    const operator = new DatabaseSync(dbPath);
    operator.prepare('DELETE FROM accounts WHERE public_key = ?').run(a.publicKeyHex);
    operator.close();
    expect(register(second)).toBe('ok');
    second.close();
  });

  it('sweeps expired, never-confirmed challenges on the next createChallenge call', () => {
    // Regression test for a High security finding (security-critic, TODO-028 round 1): nothing
    // else ever deletes expired challenge rows, so an unbounded POST /accounts stream would
    // otherwise grow this table (and the SQLite file) forever, surviving restarts. Distinguishing
    // 'not_found' (row swept away) from 'expired' (row still present) here is how this test
    // observes the sweep through the public API without reaching into SQLite directly.
    let currentTime = new Date('2026-01-01T00:00:00.000Z');
    const registry = createAccountRegistry(':memory:', 300, { now: () => currentTime });
    const { publicKeyHex: firstKey, privateKey: firstPrivateKey } = generateKeyPair();
    const { publicKeyHex: secondKey } = generateKeyPair();

    const expiredChallenge = registry.createChallenge(firstKey);
    if (typeof expiredChallenge === 'string') throw new Error('unexpected');

    currentTime = new Date('2026-01-01T00:05:01.000Z'); // past the 300s expiry
    expect(
      registry.confirmChallenge(
        expiredChallenge.challengeId,
        sign(firstPrivateKey, registrationChallengeMessage(expiredChallenge)),
      ),
    ).toEqual({
      kind: 'expired',
    }); // row still present at this point

    registry.createChallenge(secondKey); // triggers the sweep as a side effect
    expect(
      registry.confirmChallenge(
        expiredChallenge.challengeId,
        sign(firstPrivateKey, registrationChallengeMessage(expiredChallenge)),
      ),
    ).toEqual({
      kind: 'not_found',
    }); // row is now gone, not just expired

    registry.close();
  });

  it('re-confirming an already-consumed challenge with an invalid signature returns not_found', () => {
    const registry = createAccountRegistry(':memory:', 300);
    const { publicKeyHex, privateKey } = generateKeyPair();
    const { privateKey: wrongPrivateKey } = generateKeyPair();

    const challenge = registry.createChallenge(publicKeyHex);
    if (typeof challenge === 'string') throw new Error('unexpected');
    registry.confirmChallenge(challenge.challengeId, sign(privateKey, registrationChallengeMessage(challenge)));

    const result = registry.confirmChallenge(
      challenge.challengeId,
      sign(wrongPrivateKey, registrationChallengeMessage(challenge)),
    );
    expect(result).toEqual({ kind: 'not_found' });
    registry.close();
  });
});
