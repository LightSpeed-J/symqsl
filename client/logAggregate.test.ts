import { Hash256, utils } from 'symbol-sdk';
import { models as sc, SymbolFacade } from 'symbol-sdk/symbol';
import { describe, expect, it } from 'vitest';
import { encodeLogMessage, type LogMessage, type LogRecord } from '../src/log/message.js';
import { getFacade } from './facade.js';
import {
  createLogAggregate,
  logAggregateBytes,
  MAX_LOG_AGGREGATE_BYTES,
  packLogEntries,
  verifyConfirmedLogAggregate,
  type ConfirmedLogAggregateFields,
  type LogEntry,
} from './logAggregate.js';
import { accountFromPrivateKey } from './transactionBuilder.js';

const facade = getFacade('testnet');
const sender = accountFromPrivateKey(facade, '3'.repeat(64));
const peer = accountFromPrivateKey(facade, '4'.repeat(64));
const mainnetPeer = accountFromPrivateKey(getFacade('mainnet'), '4'.repeat(64));
const peerAddress = peer.address.toString();

const record = (minute: number, change: Partial<LogRecord> = {}): LogRecord => ({
  kind: 'record',
  fromCallsign: 'QA1ABC',
  toCallsign: 'QB2XYZ',
  qsoDateTimeUtc: `2026-12-01T12:${String(minute).padStart(2, '0')}:00Z`,
  band: '40m',
  mode: 'FT8',
  rstSent: '-05',
  rstReceived: '-12',
  ...change,
});
const entry = (message: LogMessage, recipientAddress = peerAddress): LogEntry => ({
  recipientAddress,
  message: encodeLogMessage(message),
});
const ack = (index: number): LogMessage => ({
  kind: 'ack',
  aggregate: 'AB'.repeat(32),
  index,
  messageHash: 'CD'.repeat(32),
});

const now = facade.now().timestamp;
const deadline = now + 2n * 3600n * 1000n;

function signed(aggregate: sc.Transaction, entries: readonly LogEntry[]): ConfirmedLogAggregateFields {
  aggregate.fee = new sc.Amount(5000n);
  const signature = facade.signTransaction(sender.keyPair, aggregate);
  aggregate.signature = new sc.Signature(signature.bytes);
  return {
    hash: facade.hashTransaction(aggregate).toString(),
    height: '100',
    timestamp: String(now),
    signerPublicKey: sender.keyPair.publicKey.toString(),
    signature: signature.toString(),
    maxFee: '5000',
    deadline: String(deadline),
    entries: entries.map(({ recipientAddress, message }) => ({
      recipientAddress,
      message: Buffer.from(message).toString('hex'),
    })),
  };
}
const build = (entries: readonly LogEntry[]): sc.Transaction =>
  createLogAggregate({ facade, signerPublicKey: sender.keyPair.publicKey, entries, deadline });
const confirmed = (entries: readonly LogEntry[]): ConfirmedLogAggregateFields => signed(build(entries), entries);

describe('log aggregates (TODO-048)', () => {
  it.each([
    ['records', [entry(record(1)), entry(record(2))], 'record'],
    ['acknowledgements', [entry(ack(0)), entry(ack(1))], 'ack'],
    ['a revocation', [entry({ kind: 'ack-revoke', aggregate: 'AB'.repeat(32), index: 0 })], 'ack-revoke'],
  ] as const)('verifies %s it built', (_name, entries, kind) => {
    const fields = confirmed(entries);
    const verified = verifyConfirmedLogAggregate(facade, fields.hash.toLowerCase(), fields);
    expect(verified).toMatchObject({
      hash: fields.hash,
      kind,
      signerAddress: sender.address.toString(),
      signerPublicKey: sender.keyPair.publicKey.toString(),
      height: 100n,
    });
    expect(verified?.entries).toHaveLength(entries.length);
  });

  it.each<[string, () => readonly LogEntry[]]>([
    ['no entries', () => []],
    ['26 entries', () => Array.from({ length: 26 }, (_, i) => entry(record(i)))],
    ['two kinds', () => [entry(record(1)), entry(ack(0))]],
    ['one target twice', () => [entry(ack(3)), entry(ack(3))]],
    ['an entry to the signer', () => [entry(record(1), sender.address.toString())]],
    ['an address on another network', () => [entry(record(1), mainnetPeer.address.toString())]],
    ['a message in another format', () => [{ recipientAddress: peerAddress, message: Buffer.from('\0hello') }]],
    [
      'more bytes than allowed',
      () => Array.from({ length: 25 }, (_, i) => entry(record(i, { comment: 'x'.repeat(300) }))),
    ],
  ])('refuses to build with %s', (_name, entries) => {
    expect(() => build(entries())).toThrow();
  });

  it('splits entries by count and by size, and every group can be built', () => {
    const small = Array.from({ length: 55 }, (_, i) => entry(record(i)));
    expect(packLogEntries(small).map((group) => group.length)).toEqual([25, 25, 5]);
    expect(packLogEntries([])).toEqual([]);

    const large = Array.from({ length: 40 }, (_, i) => entry(record(i, { comment: 'x'.repeat(200 + i * 13) })));
    const groups = packLogEntries(large);
    expect(groups.flat()).toEqual(large);
    groups.forEach((group, i) => {
      expect(build(group).size).toBeLessThanOrEqual(MAX_LOG_AGGREGATE_BYTES);
      // Greedy: the next entry would not have fitted.
      if (i + 1 < groups.length) expect(() => build([...group, groups[i + 1][0]])).toThrow();
    });
  });

  it.each([0, 1, 2, 3, 4, 5, 6, 7])('estimates the size exactly (padding case %i)', (extra) => {
    const entries = [1, 2, 3].map((i) => entry(record(i, { comment: 'x'.repeat(10 + extra + i) })));
    expect(logAggregateBytes(entries)).toBe(build(entries).size);
  });

  it('refuses a signature nobody made, even under the hash that covers it', () => {
    const fields = confirmed([entry(record(1))]);
    const aggregate = build([entry(record(1))]);
    aggregate.fee = new sc.Amount(5000n);
    // A valid signature by the same key, but over another transaction.
    const other = confirmed([entry(record(2))]).signature;
    aggregate.signature = new sc.Signature(utils.hexToUint8(other));
    const forged = { ...fields, signature: other, hash: facade.hashTransaction(aggregate).toString() };
    expect(new Hash256(forged.hash).toString()).not.toBe(fields.hash);
    expect(verifyConfirmedLogAggregate(facade, forged.hash, forged)).toBeUndefined();
  });

  it('accepts only the canonical spelling of an address', () => {
    const respelled = (address: string): string[] =>
      Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ234567', (last) => address.slice(0, -1) + last).filter(
        (other) => other !== address && facade.network.isValidAddressString(other),
      );
    const fields = confirmed([entry(record(1))]);
    expect(respelled(peerAddress)).toHaveLength(7);
    for (const recipientAddress of respelled(peerAddress)) {
      const changed = { ...fields, entries: [{ ...fields.entries[0], recipientAddress }] };
      expect(verifyConfirmedLogAggregate(facade, fields.hash, changed)).toBeUndefined();
    }
    for (const own of respelled(sender.address.toString())) expect(() => build([entry(record(1), own)])).toThrow();
  });

  it.each<[string, (fields: ConfirmedLogAggregateFields) => object]>([
    ['another hash', () => ({ hash: 'AB'.repeat(32) })],
    ['another recipient', (f) => ({ entries: [{ ...f.entries[0], recipientAddress: addressOfOther }] })],
    [
      'another content',
      (f) => ({ entries: [{ ...f.entries[0], message: Buffer.from(encodeLogMessage(record(9))).toString('hex') }] }),
    ],
    ['an entry added', (f) => ({ entries: [...f.entries, ...f.entries] })],
    [
      'another signature',
      (f) => ({ signature: `${f.signature.startsWith('00') ? '11' : '00'}${f.signature.slice(2)}` }),
    ],
    ['another signer', () => ({ signerPublicKey: peer.keyPair.publicKey.toString() })],
    ['another fee', () => ({ maxFee: '5001' })],
    ['another deadline', () => ({ deadline: String(deadline + 1n) })],
    ['a confirmation after the deadline', () => ({ timestamp: String(deadline + 1n) })],
    ['a confirmation 7 hours before the deadline', () => ({ timestamp: String(deadline - 7n * 3600n * 1000n - 1n) })],
    ['a height that is a number', () => ({ height: 100 })],
    ['no entries', () => ({ entries: undefined })],
    ['a null entry', () => ({ entries: [null] })],
  ])('does not accept a report with %s', (_name, change) => {
    const fields = confirmed([entry(record(1))]);
    expect(verifyConfirmedLogAggregate(facade, fields.hash, fields)).toBeDefined();
    const changed = { ...fields, ...change(fields) };
    expect(verifyConfirmedLogAggregate(facade, fields.hash, changed)).toBeUndefined();
  });

  it('does not accept an aggregate other than the one asked for, or one for another network', () => {
    const fields = confirmed([entry(record(1))]);
    expect(verifyConfirmedLogAggregate(facade, 'AB'.repeat(32), fields)).toBeUndefined();
    expect(verifyConfirmedLogAggregate(getFacade('mainnet'), fields.hash, fields)).toBeUndefined();
  });

  it.each<[string, object]>([
    ['mosaics', { mosaics: [{ mosaicId: 0x72c0212e67a08bcen, amount: 1n }] }],
    ['an entry signed by another account', { signerPublicKey: peer.keyPair.publicKey }],
  ])('does not accept a signed aggregate with %s', (_name, change) => {
    const entries = [entry(record(1), addressOfOther)];
    const embedded = [
      facade.transactionFactory.createEmbedded({
        type: 'transfer_transaction_v1',
        signerPublicKey: sender.keyPair.publicKey,
        recipientAddress: addressOfOther,
        mosaics: [],
        message: entries[0].message,
        ...change,
      }),
    ];
    const aggregate = facade.transactionFactory.create({
      type: 'aggregate_complete_transaction_v3',
      signerPublicKey: sender.keyPair.publicKey,
      fee: 0n,
      deadline,
      transactionsHash: SymbolFacade.hashEmbeddedTransactions(embedded),
      transactions: embedded,
    });
    const fields = signed(aggregate, entries);
    expect(verifyConfirmedLogAggregate(facade, fields.hash, fields)).toBeUndefined();
  });
});

const addressOfOther = accountFromPrivateKey(facade, '5'.repeat(64)).address.toString();
