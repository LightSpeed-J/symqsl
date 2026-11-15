import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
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

describe('createAccountRegistry', () => {
  it('runs the full register -> confirm lifecycle', () => {
    const registry = createAccountRegistry(':memory:', 300);
    const { publicKeyHex, privateKey } = generateKeyPair();

    const challenge = registry.createChallenge(publicKeyHex);
    if (challenge === 'already_active') throw new Error('unexpected');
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
    if (first === 'already_active') throw new Error('unexpected');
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
    const registry = createAccountRegistry(':memory:', 300, () => currentTime);
    const { publicKeyHex, privateKey } = generateKeyPair();

    const challenge = registry.createChallenge(publicKeyHex);
    if (challenge === 'already_active') throw new Error('unexpected');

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
    if (challenge === 'already_active') throw new Error('unexpected');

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
    if (challenge === 'already_active') throw new Error('unexpected');
    const signature = sign(privateKey, registrationChallengeMessage(challenge));

    const first = registry.confirmChallenge(challenge.challengeId, signature);
    const second = registry.confirmChallenge(challenge.challengeId, signature);
    expect(second).toEqual(first);
    registry.close();
  });

  it('sweeps expired, never-confirmed challenges on the next createChallenge call', () => {
    // Regression test for a High security finding (security-critic, TODO-028 round 1): nothing
    // else ever deletes expired challenge rows, so an unbounded POST /accounts stream would
    // otherwise grow this table (and the SQLite file) forever, surviving restarts. Distinguishing
    // 'not_found' (row swept away) from 'expired' (row still present) here is how this test
    // observes the sweep through the public API without reaching into SQLite directly.
    let currentTime = new Date('2026-01-01T00:00:00.000Z');
    const registry = createAccountRegistry(':memory:', 300, () => currentTime);
    const { publicKeyHex: firstKey, privateKey: firstPrivateKey } = generateKeyPair();
    const { publicKeyHex: secondKey } = generateKeyPair();

    const expiredChallenge = registry.createChallenge(firstKey);
    if (expiredChallenge === 'already_active') throw new Error('unexpected');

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
    if (challenge === 'already_active') throw new Error('unexpected');
    registry.confirmChallenge(challenge.challengeId, sign(privateKey, registrationChallengeMessage(challenge)));

    const result = registry.confirmChallenge(
      challenge.challengeId,
      sign(wrongPrivateKey, registrationChallengeMessage(challenge)),
    );
    expect(result).toEqual({ kind: 'not_found' });
    registry.close();
  });
});
