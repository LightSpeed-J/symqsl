import { describe, expect, it } from 'vitest';
import { encodeLogMessage, logMessageHash, type LogMessage, type LogRecord } from '../src/log/message.js';
import type { VerifiedLogAggregate } from './logAggregate.js';
import { judgeLogRecord, logRecordAt, logRecordTimeNotes, type AttestedAt } from './logJudgment.js';

const record: LogRecord = {
  kind: 'record',
  fromCallsign: 'QA1ABC',
  toCallsign: 'QB2XYZ/P',
  qsoDateTimeUtc: '2026-12-01T12:34:00Z',
  band: '40m',
  mode: 'FT8',
  rstSent: '-05',
  rstReceived: '-12',
};
const SENDER = { signerPublicKey: 'A'.repeat(64), signerAddress: 'SENDER' };
const PEER = { signerPublicKey: 'B'.repeat(64), signerAddress: 'PEER' };

function aggregate(
  hash: string,
  height: number,
  signer: typeof SENDER,
  recipientAddress: string,
  messages: LogMessage[],
): VerifiedLogAggregate {
  return {
    hash: hash.repeat(64),
    ...signer,
    kind: messages[0].kind,
    entries: messages.map((decoded) => ({ recipientAddress, message: encodeLogMessage(decoded), decoded })),
    height: BigInt(height),
    timestampMs: height * 1000,
  };
}
const target = aggregate('1', 10, SENDER, 'PEER', [{ ...record, mode: 'CW' }, record]);
const about = { aggregate: target.hash, index: 1 };
const messageHash = logMessageHash(encodeLogMessage(record));
const ack = (height: number, change: object = {}, signer = PEER, to = 'SENDER'): VerifiedLogAggregate =>
  aggregate(`2-${height}-`, height, signer, to, [{ kind: 'ack', ...about, messageHash, ...change }]);
const revoke = (height: number, change: object = {}, signer = PEER, to = 'SENDER'): VerifiedLogAggregate =>
  aggregate(`3-${height}-`, height, signer, to, [{ kind: 'ack-revoke', ...about, ...change }]);

/** Answers per key: a fixed answer, or one that depends on the height. */
function attestations(
  sender: ReturnType<AttestedAt>,
  peer: ReturnType<AttestedAt> | ((height: number) => ReturnType<AttestedAt>),
): AttestedAt {
  return (publicKey, callsign, at) => {
    if (publicKey === SENDER.signerPublicKey && callsign === 'QA1ABC') return sender;
    if (publicKey !== PEER.signerPublicKey || callsign !== 'QB2XYZ') return 'not-attested';
    return typeof peer === 'function' ? peer(Number(at.height)) : peer;
  };
}
const none = attestations('not-attested', 'not-attested');
const both = attestations('attested', 'attested');

const judge = (
  responses: VerifiedLogAggregate[],
  attestedAt: AttestedAt = none,
  change: Partial<Parameters<typeof judgeLogRecord>[0]> = {},
) =>
  judgeLogRecord({
    aggregate: target,
    index: 1,
    responses,
    responsesComplete: true,
    attestedAt,
    finalizedHeight: 1000n,
    ...change,
  });

describe('log record judgment, by the rows of design study §4.2 (TODO-048)', () => {
  it('row 1: only a record can be judged', () => {
    for (const index of [2, -1, 0.5]) expect(logRecordAt(target, index)).toBeUndefined();
    expect(logRecordAt(ack(20), 0)).toBeUndefined();
    expect(() => judge([], none, { index: 2 })).toThrow('no log record');
  });

  it('row 2: an incomplete search settles nothing, not even with an attested pair', () => {
    expect(judge([ack(20)], both, { responsesComplete: false }).state).toBe('undeterminable');
    expect(judge([], both, { responsesComplete: false }).state).toBe('undeterminable');
  });

  it('row 3: no acknowledgement, showing a revocation if there is one', () => {
    expect(judge([], both)).toMatchObject({ state: 'unconfirmed', revocations: [] });
    const revoked = judge([revoke(20)], both);
    expect(revoked.state).toBe('unconfirmed');
    expect(revoked.revocations).toHaveLength(1);
  });

  it('row 4: an attested pair', () => {
    expect(judge([ack(20)], both)).toMatchObject({
      state: 'callsign-confirmed',
      ack: { height: 20n, index: 0 },
      unattestedRevocation: false,
      attestationsIncomplete: false,
      final: true,
    });
  });

  it('row 5: a revocation by an attested key counts, before or after the acknowledgement', () => {
    expect(judge([ack(20), revoke(30)], both).state).toBe('revoked');
    expect(judge([ack(20), revoke(15)], both).state).toBe('revoked');
    // One that counts is enough, whatever the others are.
    const until30 = attestations('attested', (height) => (height <= 30 ? 'attested' : 'unknown'));
    expect(judge([ack(20), revoke(40), revoke(30)], until30).state).toBe('revoked');
  });

  it('row 6: a revocation whose attestation cannot be checked', () => {
    const unknownLater = attestations('attested', (height) => (height <= 20 ? 'attested' : 'unknown'));
    expect(judge([ack(20), revoke(30)], unknownLater)).toMatchObject({
      state: 'undeterminable',
      attestationsIncomplete: true,
    });
  });

  it('row 7: a revocation by a key no longer attested does not undo the confirmation', () => {
    const until20 = attestations('attested', (height) => (height <= 20 ? 'attested' : 'not-attested'));
    expect(judge([ack(20), revoke(30)], until20)).toMatchObject({
      state: 'callsign-confirmed',
      unattestedRevocation: true,
    });
  });

  it.each([
    ['unknown', 'attested'],
    ['attested', 'unknown'],
    ['unknown', 'unknown'],
  ] as const)('rows 8 and 10: sender %s and peer %s', (sender, peer) => {
    const by = attestations(sender, peer);
    expect(judge([ack(20), revoke(30)], by)).toMatchObject({ state: 'undeterminable', attestationsIncomplete: true });
    expect(judge([ack(20)], by)).toMatchObject({ state: 'key-confirmed', attestationsIncomplete: true });
  });

  it.each([
    ['not-attested', 'attested'],
    ['attested', 'not-attested'],
    ['not-attested', 'unknown'],
    ['unknown', 'not-attested'],
  ] as const)('rows 9 and 10: sender %s and peer %s can never be an attested pair', (sender, peer) => {
    const by = attestations(sender, peer);
    expect(judge([ack(20), revoke(30)], by)).toMatchObject({ state: 'revoked', attestationsIncomplete: false });
    expect(judge([ack(20)], by)).toMatchObject({ state: 'key-confirmed', attestationsIncomplete: false });
  });

  it('prefers an acknowledgement from an attested moment, otherwise the earliest', () => {
    const from30 = attestations('attested', (height) => (height >= 30 ? 'attested' : 'not-attested'));
    expect(judge([ack(40), ack(20), ack(30)], from30)).toMatchObject({
      state: 'callsign-confirmed',
      ack: { height: 30n },
    });
    expect(judge([ack(40), ack(20)]).ack?.height).toBe(20n);
  });

  it.each<[string, VerifiedLogAggregate]>([
    ['another record of the aggregate', ack(20, { index: 0 })],
    ['another aggregate', ack(20, { aggregate: '9'.repeat(64) })],
    ['another message', ack(20, { messageHash: '9'.repeat(64) })],
    ['another account', ack(20, {}, { signerPublicKey: 'C'.repeat(64), signerAddress: 'OTHER' })],
    ['the sender', ack(20, {}, SENDER)],
    ['the peer, but sent to someone else', ack(20, {}, PEER, 'OTHER')],
  ])('ignores an acknowledgement of or by %s', (_name, response) => {
    expect(judge([response], both).state).toBe('unconfirmed');
  });

  it('ignores revocations that are not about this record or not by the peer', () => {
    const others = [
      revoke(30, { index: 0 }),
      revoke(30, { aggregate: '9'.repeat(64) }),
      revoke(30, {}, { signerPublicKey: 'C'.repeat(64), signerAddress: 'OTHER' }),
      revoke(30, {}, PEER, 'OTHER'),
    ];
    expect(judge([ack(20), ...others], both)).toMatchObject({ state: 'callsign-confirmed', revocations: [] });
  });

  it.each<[string, VerifiedLogAggregate[]]>([
    ['an acknowledgement below the height of its record', [{ ...ack(9), timestampMs: 20_000 }]],
    ['an acknowledgement before the time of its record', [{ ...ack(20), timestampMs: 9_999 }]],
    ['a revocation older than its record', [ack(20), revoke(0)]],
    ['one revocation at two heights', [ack(20), revoke(30), { ...revoke(30), height: 40n }]],
    ['one acknowledgement at two times', [ack(20), { ...ack(20), timestampMs: 21_000 }]],
  ])('settles nothing on contradictory reports: %s', (_name, responses) => {
    for (const order of [responses, [...responses].reverse()]) {
      expect(judge(order, both)).toMatchObject({ state: 'undeterminable', contradictoryReports: true });
    }
  });

  it('accepts a response in the same block, and counts an aggregate listed twice once', () => {
    expect(judge([ack(10)], both)).toMatchObject({ state: 'callsign-confirmed', contradictoryReports: false });
    const judged = judge([ack(20), revoke(30), revoke(30)], both);
    expect(judged).toMatchObject({ state: 'revoked', contradictoryReports: false });
    expect(judged.revocations).toHaveLength(1);
  });

  it('is not disturbed by contradictory reports about other records', () => {
    expect(judge([ack(20), revoke(5, { index: 0 })], both).state).toBe('callsign-confirmed');
  });

  it('asks about each key at the height and time its own entry was confirmed', () => {
    const asked: unknown[] = [];
    judge([ack(20), revoke(30)], (publicKey, callsign, at) => {
      asked.push([publicKey[0], callsign, at]);
      return 'attested';
    });
    expect(asked).toEqual([
      ['A', 'QA1ABC', { height: 10n, timeMs: 10_000 }],
      ['B', 'QB2XYZ', { height: 20n, timeMs: 20_000 }],
      ['B', 'QB2XYZ', { height: 30n, timeMs: 30_000 }],
    ]);
  });

  it('never calls a callsign attested when its base callsign cannot be told', () => {
    const odd = aggregate('1', 10, SENDER, 'PEER', [{ ...record, toCallsign: '///' }]);
    const oddAck = ack(20, { index: 0, messageHash: logMessageHash(odd.entries[0].message) });
    const everyone: AttestedAt = () => 'attested';
    expect(judge([oddAck], everyone, { aggregate: odd, index: 0 }).state).toBe('key-confirmed');
  });

  it('is final only when everything it rests on is finalized', () => {
    expect(judge([ack(20)], both, { finalizedHeight: 20n }).final).toBe(true);
    expect(judge([ack(20)], both, { finalizedHeight: 19n }).final).toBe(false);
    expect(judge([], both, { finalizedHeight: 9n }).final).toBe(false);
    expect(judge([ack(20), revoke(30)], both, { finalizedHeight: 29n }).final).toBe(false);
  });

  it('notes a record confirmed before its QSO and a late acknowledgement', () => {
    const qso = Date.parse(record.qsoDateTimeUtc);
    const day = 24 * 60 * 60 * 1000;
    const clock = 5 * 60 * 1000;
    expect(logRecordTimeNotes(record, qso - clock - 1)).toEqual({ recordedBeforeQso: true });
    expect(logRecordTimeNotes(record, qso - clock)).toEqual({ recordedBeforeQso: false });
    expect(logRecordTimeNotes(record, qso, qso + 30 * day)).toEqual({ recordedBeforeQso: false });
    expect(logRecordTimeNotes(record, qso, qso + 31 * day)).toEqual({ recordedBeforeQso: false, lateAckDays: 31 });
  });
});
