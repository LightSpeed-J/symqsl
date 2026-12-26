// What stands between `create` and real XYM on mainnet. At a terminal a person always confirms the
// whole card, last thing before it is sent (`createNeedsConsent`, `describeCardToIssue`; TODO-107).
// Where nobody can be asked (no terminal: scripts, but also mintty, `ssh host cmd`, `docker run -i`),
// a key left in an environment variable from earlier work would lock real XYM without a word, so
// the account must be named beforehand with `--expect-account` (TODO-058 (3)). Pure, so every
// branch is tested.

import type { QslCardData } from '../src/qsl/types.js';
import { displaySafe, displaySafeLine } from './displaySafe.js';
import { formatXym } from './spendingLimits.js';

export type MainnetAccountDecision = { kind: 'proceed' } | { kind: 'refuse'; message: string };

/** An address as typed (base32, any case, hyphens allowed), normalized for comparison. */
function normalized(address: string): string {
  return address.replace(/-/g, '').toUpperCase();
}

export function mainnetAccountDecision(input: {
  network: 'testnet' | 'mainnet';
  keyFromEnvironment: boolean;
  interactive: boolean;
  /** `--expect-account`, if given. */
  expectedAccount?: string;
  /** The base32 address the key signs for. */
  signingAccount: string;
}): MainnetAccountDecision {
  if (input.expectedAccount !== undefined) {
    // Checked on every network when given: it is the user's own statement of intent.
    return normalized(input.expectedAccount) === normalized(input.signingAccount)
      ? { kind: 'proceed' }
      : {
          kind: 'refuse',
          message:
            `The key signs for account ${input.signingAccount}, not the --expect-account ${input.expectedAccount}; ` +
            'nothing was signed or sent. Check which key is set in the environment.',
        };
  }
  // At a terminal the question about the whole card, which names the account, follows.
  if (input.network !== 'mainnet' || !input.keyFromEnvironment || input.interactive) return { kind: 'proceed' };
  return {
    kind: 'refuse',
    message:
      `On mainnet, a key from an environment variable needs a confirmation, but there is no terminal to ask on. ` +
      `If ${input.signingAccount} is the account you mean, run again with --expect-account ${input.signingAccount}; ` +
      'nothing was signed or sent.',
  };
}

/**
 * Whether `create` must show the card and get a yes before sending it (TODO-107): always at a
 * terminal on mainnet, whatever the options, since a command line somebody else wrote can name any
 * recipient and `--expect-account` too. Testnet XYM has no value, and a run without a terminal has
 * nobody to ask (see {@link mainnetAccountDecision}).
 */
export function createNeedsConsent(input: { network: 'testnet' | 'mainnet'; interactive: boolean }): boolean {
  return input.network === 'mainnet' && input.interactive;
}

export interface CardToIssue {
  senderAddress: string;
  recipientAddress: string;
  recipientPublicKey: string;
  serverUrl: string;
  feeMicroXym: bigint;
  lockMicroXym: bigint;
  lockDurationBlocks: bigint;
  approvalDeadlineUtc: string;
  /** Options that loosened the default spending limits, if any. */
  loosened: string[];
  qslData: QslCardData;
}

/**
 * The server a card goes to: its origin in full, as the URL parser reads it (a look-alike host in
 * punycode), since a cut or a raw string could hide the real host; then the path, if there is one.
 */
function describeServer(serverUrl: string): string {
  const { origin, pathname, search } = new URL(serverUrl);
  const path = `${pathname}${search}`;
  return path === '/' ? origin : `${origin} (path ${displaySafeLine(path, 100)})`;
}

/**
 * What a mainnet `create` is about to send, as shown right before the question. The amounts are the
 * server's request, and the QSO and server may come from a command line somebody else wrote. The
 * QSO comes first: a long comment could otherwise scroll the accounts, server and cost out of view,
 * or imitate them next to the question.
 */
export function describeCardToIssue(card: CardToIssue): string {
  return [
    'About to issue a QSL card on MAINNET (real XYM) for this QSO:',
    displaySafe(JSON.stringify(card.qslData, null, 2)),
    'Check these before you answer:',
    `  From:   ${card.senderAddress} (your account)`,
    `  To:     ${card.recipientAddress}`,
    `          public key ${card.recipientPublicKey.toUpperCase()}`,
    `  Server: ${describeServer(card.serverUrl)}`,
    `  Cost:   up to ${formatXym(card.feeMicroXym)} in fees, and ${formatXym(card.lockMicroXym)} locked for ` +
      `${card.lockDurationBlocks} blocks`,
    `          (lost if the card is not approved before ${card.approvalDeadlineUtc})`,
    ...(card.loosened.length > 0
      ? [
          `  NOTE:   you loosened the default spending limits (${card.loosened.join(', ')}); the server asked for ` +
            'these amounts.',
        ]
      : []),
  ].join('\n');
}
