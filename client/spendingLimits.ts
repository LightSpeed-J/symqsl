import type { NetworkParams } from './apiClient.js';
import { quoted } from './displaySafe.js';
import type { SymbolNetwork } from './facade.js';

const MICRO_XYM_PER_XYM = 1_000_000n;

/**
 * Upper bounds the CLI enforces on what a `create` may spend, before anything is sent. The values
 * a transaction is built from (fee multiplier, hash lock amount/duration) come from the symqsl
 * server's `GET /network/params`, which the client cannot otherwise trust: a compromised or
 * impersonated server could ask for an arbitrarily large fee or bond (risk R8 / TODO-016).
 */
export interface SpendingLimits {
  /** Combined max fee of the hash lock and the aggregate bonded transaction, in micro-XYM. */
  maxTotalFeeMicroXym: bigint;
  /** Max hash lock (bond) amount, in micro-XYM. Refunded on confirmation, forfeited on expiry. */
  maxHashLockMicroXym: bigint;
  /** Max hash lock duration, in blocks: how long the bond can stay locked (and at risk). */
  maxHashLockDurationBlocks: bigint;
  /**
   * Min hash lock duration, in blocks. Too short a lock expires before the contacted station can
   * realistically approve, forfeiting the whole bond — so a hostile server could burn the bond by
   * asking for a near-zero duration even with every other value in range.
   */
  minHashLockDurationBlocks: bigint;
}

/**
 * Defaults: 1 XYM of fees covers a minimal QSL card (~680 bytes for aggregate + hash lock) up to a
 * fee multiplier of ~1470, and a near-max-size one (~1.6KB, comment near the message cap) up to
 * ~610, both well above the ~100 the network normally recommends; 10 XYM is the bond Symbol
 * requires per aggregate bonded transaction (`lockedFundsPerAggregate`); 5760 blocks (~48h) is its
 * max lock duration; 1440 blocks (~12h) leaves the contacted station a realistic window to approve.
 */
export const DEFAULT_SPENDING_LIMITS: SpendingLimits = {
  maxTotalFeeMicroXym: 1n * MICRO_XYM_PER_XYM,
  maxHashLockMicroXym: 10n * MICRO_XYM_PER_XYM,
  maxHashLockDurationBlocks: 5760n,
  minHashLockDurationBlocks: 1440n,
};

export class SpendingLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SpendingLimitError';
  }
}

const XYM_AMOUNT_PATTERN = /^\d+(?:\.\d{1,6})?$/;
const UNSIGNED_INTEGER_PATTERN = /^\d+$/;

/** Parses a decimal XYM amount (at most 6 fractional digits, XYM's divisibility) to micro-XYM, exactly. */
export function parseXymAmount(value: string, fieldName: string): bigint {
  if (!XYM_AMOUNT_PATTERN.test(value)) {
    throw new Error(
      `${fieldName} must be a non-negative XYM amount with at most 6 decimal places (got ${quoted(value)})`,
    );
  }
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * MICRO_XYM_PER_XYM + BigInt(fraction.padEnd(6, '0'));
}

function parseUnsignedInteger(value: string, fieldName: string): bigint {
  if (!UNSIGNED_INTEGER_PATTERN.test(value)) {
    throw new Error(`${fieldName} must be a non-negative integer (got ${quoted(value)})`);
  }
  return BigInt(value);
}

function positiveIntegerFromServer(value: unknown, fieldName: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(`Server returned an invalid ${fieldName}`);
  }
  return value;
}

/** Formats micro-XYM as a decimal XYM string for error messages. */
export function formatXym(microXym: bigint): string {
  const fraction = (microXym % MICRO_XYM_PER_XYM).toString().padStart(6, '0').replace(/0+$/, '');
  return `${microXym / MICRO_XYM_PER_XYM}${fraction ? `.${fraction}` : ''} XYM`;
}

/** Builds limits from optional CLI flag values, falling back to {@link DEFAULT_SPENDING_LIMITS}. */
export function spendingLimitsFromFlags(flags: Record<string, string>): SpendingLimits {
  const maxFee = flags['max-fee-xym'];
  const maxHashLock = flags['max-hash-lock-xym'];
  const maxDuration = flags['max-hash-lock-duration-blocks'];
  const minDuration = flags['min-hash-lock-duration-blocks'];
  return {
    maxTotalFeeMicroXym:
      maxFee === undefined ? DEFAULT_SPENDING_LIMITS.maxTotalFeeMicroXym : parseXymAmount(maxFee, '--max-fee-xym'),
    maxHashLockMicroXym:
      maxHashLock === undefined
        ? DEFAULT_SPENDING_LIMITS.maxHashLockMicroXym
        : parseXymAmount(maxHashLock, '--max-hash-lock-xym'),
    maxHashLockDurationBlocks:
      maxDuration === undefined
        ? DEFAULT_SPENDING_LIMITS.maxHashLockDurationBlocks
        : parseUnsignedInteger(maxDuration, '--max-hash-lock-duration-blocks'),
    minHashLockDurationBlocks:
      minDuration === undefined
        ? DEFAULT_SPENDING_LIMITS.minHashLockDurationBlocks
        : parseUnsignedInteger(minDuration, '--min-hash-lock-duration-blocks'),
  };
}

/** The limits looser than the defaults, as the options that set them; stricter ones don't count. */
export function loosenedLimits(limits: SpendingLimits): string[] {
  const defaults = DEFAULT_SPENDING_LIMITS;
  return [
    ...(limits.maxTotalFeeMicroXym > defaults.maxTotalFeeMicroXym ? ['--max-fee-xym'] : []),
    ...(limits.maxHashLockMicroXym > defaults.maxHashLockMicroXym ? ['--max-hash-lock-xym'] : []),
    ...(limits.maxHashLockDurationBlocks > defaults.maxHashLockDurationBlocks
      ? ['--max-hash-lock-duration-blocks']
      : []),
    ...(limits.minHashLockDurationBlocks < defaults.minHashLockDurationBlocks
      ? ['--min-hash-lock-duration-blocks']
      : []),
  ];
}

/**
 * Why loosened limits can't be used, or `undefined` if they can. The limits are what stops a hostile
 * server from asking for an enormous fee, so on mainnet a command line may loosen them only where a
 * person then sees the amounts and agrees (TODO-067): a busy network and a lying server look alike.
 * In an AI assistant's shell not even at a terminal, where the assistant could type the answer itself.
 */
export function loosenedLimitsError(input: {
  limits: SpendingLimits;
  network: SymbolNetwork;
  interactive: boolean;
  agentShell: boolean;
}): string | undefined {
  const loosened = loosenedLimits(input.limits);
  if (loosened.length === 0 || input.network !== 'mainnet') return undefined;
  if (input.agentShell) {
    return (
      `This looks like an AI assistant running the command: on mainnet, ${loosened.join(', ')} may loosen the default ` +
      'spending limits only when you run it yourself in your own terminal; nothing was signed or sent'
    );
  }
  if (input.interactive) return undefined;
  return (
    `On mainnet, ${loosened.join(', ')} may loosen the default spending limits only in an interactive terminal, ` +
    'where a person confirms the amounts; nothing was signed or sent'
  );
}

export interface CheckedNetworkParams {
  currencyMosaicId: bigint;
  feeMultiplier: bigint;
  hashLockMicroXym: bigint;
  hashLockDurationBlocks: bigint;
  maxApprovalWindowHours: number;
  blockGenerationTargetSeconds: number;
  /** Largest QSL message (bytes) to build: the server's figure, but never above Symbol's default 1024. */
  maxMessageSize: number;
}

// Symbol's default `plugins.transfer.maxMessageSize`. A server can only lower it (untrusted, R8):
// a raised figure could only lead to a card the node rejects after the bond is locked.
export const MAX_QSL_MESSAGE_BYTES = 1024;

/**
 * Checks the server's node is on the network the user chose (`--network`, default testnet). Every
 * transaction is signed for one network, and mainnet spends real XYM, so this is never inferred
 * from the server: a server claiming mainnet to a testnet user, or the reverse, is refused, and so
 * is one that does not say (TODO-064 (7)).
 */
export function assertServerNetwork(params: Pick<NetworkParams, 'network'>, expected: SymbolNetwork): void {
  // A server that does not say which network its node is on is refused, never assumed to be testnet:
  // a read on the wrong network would pass a card off as evidence there (TODO-064 (7)).
  const actual = params.network;
  if (actual === undefined) {
    throw new Error("The server did not say which Symbol network its node is on (GET /network/params' network)");
  }
  if (actual !== expected) {
    throw new Error(
      `The server's Symbol node is on ${quoted(actual)}, but this command is for ${expected} ` +
        `(choose the network with --network ${expected === 'testnet' ? 'mainnet' : 'testnet'} only if you meant it)`,
    );
  }
}

/**
 * Validates the shape of the server's `GET /network/params` response and checks the hash lock
 * against `limits`. Throws before anything is built or signed. The resulting fee is checked
 * separately by {@link assertTotalFeeWithinLimit}, since it depends on the built transactions' size.
 */
export function checkNetworkParams(
  params: NetworkParams,
  limits: SpendingLimits,
  network: SymbolNetwork = 'testnet',
): CheckedNetworkParams {
  assertServerNetwork(params, network);
  if (typeof params.hashLockAmountXym !== 'number' || !Number.isFinite(params.hashLockAmountXym)) {
    throw new Error('Server returned an invalid hashLockAmountXym');
  }
  const checked: CheckedNetworkParams = {
    currencyMosaicId: parseUnsignedInteger(String(params.currencyMosaicId), 'currencyMosaicId from the server'),
    feeMultiplier: parseUnsignedInteger(String(params.feeMultiplier), 'feeMultiplier from the server'),
    // Via the decimal string form, not float arithmetic, so e.g. 10.000001 parses exactly.
    hashLockMicroXym: parseXymAmount(String(params.hashLockAmountXym), 'hashLockAmountXym from the server'),
    hashLockDurationBlocks: parseUnsignedInteger(
      String(params.hashLockDurationBlocks),
      'hashLockDurationBlocks from the server',
    ),
    // Untrusted like the rest (R8): `approvalWindowHours` only ever lets these *shorten* the window.
    maxApprovalWindowHours: positiveIntegerFromServer(params.maxApprovalWindowHours, 'maxApprovalWindowHours'),
    blockGenerationTargetSeconds: positiveIntegerFromServer(
      params.blockGenerationTargetSeconds,
      'blockGenerationTargetSeconds',
    ),
    maxMessageSize:
      params.maxMessageSize === undefined
        ? MAX_QSL_MESSAGE_BYTES
        : Math.min(positiveIntegerFromServer(params.maxMessageSize, 'maxMessageSize'), MAX_QSL_MESSAGE_BYTES),
  };

  if (checked.hashLockMicroXym > limits.maxHashLockMicroXym) {
    throw new SpendingLimitError(
      `Server requested a ${formatXym(checked.hashLockMicroXym)} hash lock, above the ${formatXym(limits.maxHashLockMicroXym)} limit ` +
        '(raise it with --max-hash-lock-xym only if you trust this server)',
    );
  }
  if (checked.hashLockDurationBlocks > limits.maxHashLockDurationBlocks) {
    throw new SpendingLimitError(
      `Server requested a ${checked.hashLockDurationBlocks}-block hash lock duration, above the ${limits.maxHashLockDurationBlocks}-block limit ` +
        '(raise it with --max-hash-lock-duration-blocks only if you trust this server)',
    );
  }
  if (checked.hashLockDurationBlocks < limits.minHashLockDurationBlocks) {
    throw new SpendingLimitError(
      `Server requested a ${checked.hashLockDurationBlocks}-block hash lock duration, below the ${limits.minHashLockDurationBlocks}-block minimum ` +
        '(a lock that expires before the contacted station approves forfeits the whole bond; lower the minimum with ' +
        '--min-hash-lock-duration-blocks only if you trust this server)',
    );
  }
  return checked;
}

/** Checks the combined fee of the built-and-signed transactions against `limits`, before submission. */
export function assertTotalFeeWithinLimit(totalFeeMicroXym: bigint, limits: SpendingLimits): void {
  if (totalFeeMicroXym > limits.maxTotalFeeMicroXym) {
    throw new SpendingLimitError(
      `Transaction fees would total ${formatXym(totalFeeMicroXym)}, above the ${formatXym(limits.maxTotalFeeMicroXym)} limit ` +
        '(the server-supplied fee multiplier may be inflated; raise the limit with --max-fee-xym only if you trust this server)',
    );
  }
}
