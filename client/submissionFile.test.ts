import { describe, expect, it } from 'vitest';
import {
  defaultSubmissionFileName,
  parseSavedSubmission,
  serializeSavedSubmission,
  type SavedSubmission,
} from './submissionFile.js';

const SAVED: SavedSubmission = {
  format: 'symqsl-submission-v1',
  network: 'testnet',
  approvalDeadlineUtc: '2026-10-27T00:00:00.000Z',
  submission: {
    signedHashLockPayload: '{"payload":"AA"}',
    signedAggregatePayload: '{"payload":"BB"}',
    aggregateTransactionHash: 'B'.repeat(64),
    hashLockTransactionHash: 'A'.repeat(64),
  },
};

describe('saved submission files (TODO-036)', () => {
  it('round-trips what create saves', () => {
    expect(parseSavedSubmission(serializeSavedSubmission(SAVED), 'f.json')).toEqual(SAVED);
  });

  it('names the file after the card, so two creates never share one', () => {
    expect(defaultSubmissionFileName('ABCDEF0123456789' + 'F'.repeat(48))).toBe(
      'symqsl-submission-ABCDEF0123456789.json',
    );
  });

  it.each([
    ['not JSON', '{'],
    ['JSON null', 'null'],
    ['a null submission', JSON.stringify({ ...SAVED, submission: null })],
    ['another format', JSON.stringify({ ...SAVED, format: 'x' })],
    ['an unknown network', JSON.stringify({ ...SAVED, network: 'devnet' })],
    [
      'a non-string payload',
      JSON.stringify({ ...SAVED, submission: { ...SAVED.submission, signedAggregatePayload: 1 } }),
    ],
    [
      'a card ID that is not a hash',
      JSON.stringify({
        ...SAVED,
        submission: { ...SAVED.submission, aggregateTransactionHash: 'B'.repeat(63) + '\n' },
      }),
    ],
    [
      'a lock ID that is not a hash',
      JSON.stringify({ ...SAVED, submission: { ...SAVED.submission, hashLockTransactionHash: '$(id)' } }),
    ],
    ['a deadline that is not a date', JSON.stringify({ ...SAVED, approvalDeadlineUtc: 'soon' })],
  ])('refuses %s with one clear message', (_name, text) => {
    expect(() => parseSavedSubmission(text, 'f.json')).toThrow('f.json is not a submission file saved by create');
  });
});
