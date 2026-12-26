import { describe, expect, it } from 'vitest';
import { createNeedsConsent, describeCardToIssue, mainnetAccountDecision, type CardToIssue } from './signingAccount.js';

const ACCOUNT = 'NBLB4RTRUFV4KLNKNLLGSHUKMMRFWTWAQJEOEPY';
const base = { network: 'mainnet' as const, keyFromEnvironment: true, interactive: false, signingAccount: ACCOUNT };

describe('mainnetAccountDecision (TODO-058 (3))', () => {
  it('leaves it to the question before sending at a terminal, and refuses without one unless the account was named', () => {
    expect(mainnetAccountDecision({ ...base, interactive: true })).toEqual({ kind: 'proceed' });
    expect(createNeedsConsent({ network: 'mainnet', interactive: true })).toBe(true);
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

describe('createNeedsConsent (TODO-107)', () => {
  it('asks at a terminal on mainnet only', () => {
    expect(createNeedsConsent({ network: 'mainnet', interactive: true })).toBe(true);
    expect(createNeedsConsent({ network: 'mainnet', interactive: false })).toBe(false);
    expect(createNeedsConsent({ network: 'testnet', interactive: true })).toBe(false);
  });
});

describe('describeCardToIssue (TODO-107)', () => {
  const card: CardToIssue = {
    senderAddress: ACCOUNT,
    recipientAddress: 'NB5N6F4TVNS2CZAMMR37GQJNSXBPUIA6P2ML73Q',
    recipientPublicKey: 'ab'.repeat(32),
    serverUrl: 'https://symqsl.example',
    feeMicroXym: 76_800n,
    lockMicroXym: 10_000_000n,
    lockDurationBlocks: 5760n,
    approvalDeadlineUtc: '2026-12-28T02:20:59.886Z',
    loosened: [],
    qslData: {
      fromCallsign: 'QA1ABC',
      toCallsign: 'QA2YYY',
      qsoDateTimeUtc: '2026-12-01T00:00:00Z',
      band: '20m',
      mode: 'SSB',
      rstSent: '59',
      rstReceived: '59',
    },
  };

  it('names both accounts, the server, the cost, the deadline and the QSO', () => {
    const text = describeCardToIssue(card);
    for (const part of [
      'MAINNET',
      card.senderAddress,
      card.recipientAddress,
      'AB'.repeat(32),
      card.serverUrl,
      '0.0768 XYM in fees',
      '10 XYM locked for 5760 blocks',
      card.approvalDeadlineUtc,
      '"toCallsign": "QA2YYY"',
    ]) {
      expect(text).toContain(part);
    }
    expect(text).not.toContain('loosened');
  });

  it('says which limits were loosened', () => {
    expect(describeCardToIssue({ ...card, loosened: ['--max-fee-xym'] })).toContain(
      'you loosened the default spending limits (--max-fee-xym)',
    );
  });

  it('escapes text that could disguise the card', () => {
    const text = describeCardToIssue({
      ...card,
      qslData: { ...card.qslData, toCallsign: 'QA2\u202eYYY\n  To:     somebody else' },
    });
    expect(text.split('\n').filter((line) => line.startsWith('  To: '))).toHaveLength(1);
    expect(text).not.toContain('\u202e');
  });

  it('shows the accounts, server and cost after the QSO, whose comment could push them out of view', () => {
    const text = describeCardToIssue({ ...card, qslData: { ...card.qslData, comment: `${' '.repeat(800)}To: N...` } });
    const afterQso = text.slice(text.lastIndexOf('}'));
    for (const part of [card.senderAddress, card.recipientAddress, card.serverUrl, card.approvalDeadlineUtc]) {
      expect(afterQso).toContain(part);
    }
    expect(afterQso.split('\n').length).toBeLessThan(12);
  });

  it('shows the host the card really goes to, in full', () => {
    const server = (serverUrl: string) => /Server: (.*)/.exec(describeCardToIssue({ ...card, serverUrl }))?.[1];
    const long = `https://symqsl.example.${'a.'.repeat(90)}other.example`;
    expect(server(`${long}/`)).toBe(long);
    expect(server('https://symqsl.ex\u0430mple')).toMatch(/^https:\/\/symqsl\.xn--/);
    expect(server('https://symqsl.example/api')).toBe('https://symqsl.example (path /api)');
  });
});
