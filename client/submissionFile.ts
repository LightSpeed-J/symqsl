import type { SymbolNetwork } from './facade.js';

/** What `create` saves before submitting, so a failed relay can be retried with `resubmit` (TODO-036). */
export interface SavedSubmission {
  format: 'symqsl-submission-v1';
  network: SymbolNetwork;
  approvalDeadlineUtc: string;
  submission: {
    signedHashLockPayload: string;
    signedAggregatePayload: string;
    aggregateTransactionHash: string;
    hashLockTransactionHash: string;
  };
}

/** The default file name for a submission: unique per card, so concurrent creates never collide. */
export function defaultSubmissionFileName(aggregateTransactionHash: string): string {
  return `symqsl-submission-${aggregateTransactionHash.slice(0, 16)}.json`;
}

export function serializeSavedSubmission(saved: SavedSubmission): string {
  return `${JSON.stringify(saved, null, 2)}\n`;
}

/**
 * Parses a file `create` saved. Anything else — not JSON, another format, missing or non-string
 * fields — is refused with one clear message rather than a TypeError deep in `resubmit`.
 */
export function parseSavedSubmission(text: string, fileName: string): SavedSubmission {
  const invalid = () => new Error(`${fileName} is not a submission file saved by create`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw invalid();
  }
  if (typeof parsed !== 'object' || parsed === null) throw invalid();
  const saved = parsed as Partial<Record<keyof SavedSubmission, unknown>>;
  const submission = saved.submission as Partial<Record<keyof SavedSubmission['submission'], unknown>> | null;
  if (
    saved.format !== 'symqsl-submission-v1' ||
    (saved.network !== 'testnet' && saved.network !== 'mainnet') ||
    typeof saved.approvalDeadlineUtc !== 'string' ||
    typeof submission !== 'object' ||
    submission === null ||
    typeof submission.signedHashLockPayload !== 'string' ||
    typeof submission.signedAggregatePayload !== 'string' ||
    typeof submission.aggregateTransactionHash !== 'string' ||
    typeof submission.hashLockTransactionHash !== 'string' ||
    // These two also reach printed text (the request the issuer forwards after resubmit).
    !/^[0-9A-Fa-f]{64}$/.test(submission.aggregateTransactionHash) ||
    !/^[0-9A-Fa-f]{64}$/.test(submission.hashLockTransactionHash) ||
    Number.isNaN(Date.parse(saved.approvalDeadlineUtc))
  ) {
    throw invalid();
  }
  return {
    format: saved.format,
    network: saved.network,
    approvalDeadlineUtc: saved.approvalDeadlineUtc,
    submission: {
      signedHashLockPayload: submission.signedHashLockPayload,
      signedAggregatePayload: submission.signedAggregatePayload,
      aggregateTransactionHash: submission.aggregateTransactionHash,
      hashLockTransactionHash: submission.hashLockTransactionHash,
    },
  };
}
