// Pure helpers for what the CLI tells the user about chain state it reads back through the symqsl
// server (TODO-058): whether an account can pay for what is about to be sent, and what happened to a
// transaction after it was announced. Both rest on what the server reports, which a hostile server
// can falsify, so they only ever stop early or explain — they never change what is signed.

const MICRO_PER_XYM = 1_000_000n;

/** A micro-XYM amount as XYM with up to 6 decimals, e.g. `10.5 XYM`. */
export function formatMicroXym(micro: bigint): string {
  const whole = micro / MICRO_PER_XYM;
  const fraction = (micro % MICRO_PER_XYM).toString().padStart(6, '0').replace(/0+$/, '');
  return `${whole}${fraction ? `.${fraction}` : ''} XYM`;
}

/** What `GET /balances/:address` answers. Untrusted: checked here before use. */
export interface BalanceAnswer {
  address?: unknown;
  amount?: unknown;
}

/**
 * Throws when the server-reported balance is below `requiredMicro` — before anything is sent, so an
 * unfunded account doesn't announce a transaction the node then refuses (e.g. with
 * `Failure_Core_Insufficient_Balance`, as in the TODO-002 run). Returns the balance. An answer that
 * isn't a well-formed balance for `addressHex` is an error too, rather than a silent pass.
 */
export function assertBalanceCovers(
  answer: BalanceAnswer,
  addressHex: string,
  requiredMicro: bigint,
  purpose: string,
): bigint {
  if (
    typeof answer.address !== 'string' ||
    answer.address.toUpperCase() !== addressHex.toUpperCase() ||
    typeof answer.amount !== 'string' ||
    !/^\d{1,20}$/.test(answer.amount)
  ) {
    throw new Error("The server's balance answer is malformed or for another account; nothing was sent");
  }
  const balance = BigInt(answer.amount);
  if (balance < requiredMicro) {
    throw new Error(
      `The account holds ${formatMicroXym(balance)}, but ${purpose} needs up to ${formatMicroXym(requiredMicro)}; ` +
        'nothing was sent. Fund the account first.',
    );
  }
  return balance;
}

/** What `GET /transactions/:hash/status` answers. Untrusted: checked here before use. */
export interface TransactionStatusAnswer {
  group?: unknown;
  code?: unknown;
}

export type AnnouncedOutcome =
  { kind: 'confirmed' } | { kind: 'pending' } | { kind: 'failed'; code: string } | { kind: 'unknown' };

/**
 * Reduces a status answer to what `claim` acts on; anything malformed counts as unknown. Never base
 * advice to re-run `create` on it: a hostile server's false "failed" would then lock a second bond.
 */
export function announcedOutcome(answer: TransactionStatusAnswer): AnnouncedOutcome {
  switch (answer.group) {
    case 'confirmed':
      return { kind: 'confirmed' };
    case 'unconfirmed':
    case 'partial':
      return { kind: 'pending' };
    case 'failed':
      return {
        kind: 'failed',
        code: typeof answer.code === 'string' && /^[A-Za-z0-9_]{1,100}$/.test(answer.code) ? answer.code : 'unknown',
      };
    default:
      return { kind: 'unknown' };
  }
}

/** A plain-language hint for the node's most common refusal codes (shown next to the code itself). */
export function failureHint(code: string): string | undefined {
  if (code === 'Failure_Core_Insufficient_Balance') return 'the account has too little XYM for the fee';
  if (code.startsWith('Failure_Core_Past_Deadline') || code === 'Failure_Core_Future_Deadline') {
    return "the transaction's deadline was not accepted (check this computer's clock)";
  }
  if (code === 'Failure_Metadata_Value_Size_Delta_Mismatch' || code === 'Failure_Metadata_Value_Too_Small') {
    return 'the account already has a different value under this key';
  }
  return undefined;
}
