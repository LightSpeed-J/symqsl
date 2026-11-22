import { describe, expect, it } from 'vitest';
import { mainnetAccountDecision } from './signingAccount.js';

const ACCOUNT = 'NBLB4RTRUFV4KLNKNLLGSHUKMMRFWTWAQJEOEPY';
const base = { network: 'mainnet' as const, keyFromEnvironment: true, interactive: false, signingAccount: ACCOUNT };

describe('mainnetAccountDecision (TODO-058 (3))', () => {
  it('asks at a terminal, and refuses without one unless the account was named', () => {
    expect(mainnetAccountDecision({ ...base, interactive: true })).toEqual({ kind: 'ask' });
    const refused = mainnetAccountDecision(base);
    expect(refused.kind).toBe('refuse');
    expect(refused.kind === 'refuse' && refused.message).toContain(`--expect-account ${ACCOUNT}`);
  });

  it('proceeds when --expect-account matches, in any case or with hyphens', () => {
    expect(mainnetAccountDecision({ ...base, expectedAccount: ACCOUNT.toLowerCase() })).toEqual({ kind: 'proceed' });
    expect(mainnetAccountDecision({ ...base, expectedAccount: `${ACCOUNT.slice(0, 6)}-${ACCOUNT.slice(6)}` })).toEqual({
      kind: 'proceed',
    });
  });

  it('refuses a mismatching --expect-account on any network', () => {
    expect(mainnetAccountDecision({ ...base, network: 'testnet', expectedAccount: 'TA7DQ6' }).kind).toBe('refuse');
  });

  it('does not get in the way on testnet or with a typed-in key', () => {
    expect(mainnetAccountDecision({ ...base, network: 'testnet' })).toEqual({ kind: 'proceed' });
    expect(mainnetAccountDecision({ ...base, keyFromEnvironment: false })).toEqual({ kind: 'proceed' });
  });
});
