// Whether `create` may sign on mainnet with a key it took from an environment variable (TODO-058
// (3)). A key left there from earlier work would lock real XYM without a word, and the
// "Issuing from account ..." line is easy to overlook, so a person must confirm the account — or,
// where nobody can be asked (no terminal: scripts, but also mintty, `ssh host cmd`, `docker run -i`),
// name it beforehand with `--expect-account`. Pure, so every branch is tested.

export type MainnetAccountDecision = { kind: 'proceed' } | { kind: 'ask' } | { kind: 'refuse'; message: string };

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
  if (input.network !== 'mainnet' || !input.keyFromEnvironment) return { kind: 'proceed' };
  if (input.interactive) return { kind: 'ask' };
  return {
    kind: 'refuse',
    message:
      `On mainnet, a key from an environment variable needs a confirmation, but there is no terminal to ask on. ` +
      `If ${input.signingAccount} is the account you mean, run again with --expect-account ${input.signingAccount}; ` +
      'nothing was signed or sent.',
  };
}
