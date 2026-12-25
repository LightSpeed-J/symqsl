import { Hash256, PublicKey } from 'symbol-sdk';
import { SymbolFacade, models } from 'symbol-sdk/symbol';
import { describe, expect, it } from 'vitest';
import type { QslCardView } from '../src/qsl/types.js';
import { getFacade } from './facade.js';
import { confirmedCardProblem, createQslAggregate, verifyPendingQslCard } from './qslCard.js';
import { accountFromPrivateKey } from './transactionBuilder.js';

const CARD_ID = '6BA0429D71E95984B2D5F5133C2B9E1975092EDC0259E7A2DA5985AAACA5C59A';

// A real card, confirmed on the public testnet on 2026-11-15 (TODO-002; the verification procedure's
// example), so what is checked here is what the network signed and hashed, not our own builder's output.
const CARD: QslCardView = {
  aggregateTransactionHash: CARD_ID,
  state: 'approved',
  network: 'testnet',
  messageHex: Buffer.concat([
    Buffer.from([0]),
    Buffer.from(
      '{"fromCallsign":"XX0XXX","toCallsign":"YY9YYY","qsoDateTimeUtc":"2026-11-15T00:00:00Z","band":"7MHz",' +
        '"mode":"CW","rstSent":"599","rstReceived":"599","comment":"symqsl testnet E2E (TODO-002)"}',
    ),
  ])
    .toString('hex')
    .toUpperCase(),
  issuerPublicKey: '66DC22CA54DC41C5AC57AF875B40E53731FF8A8F5CB958755A7A6BB958D49D29',
  approverPublicKey: 'CF0BAEB532EDECA1AB5054AA829CA4E969B03D3BFEA03CDF14E18D1B9FFAC8F0',
  issuerSignature:
    '904D0D725E0B199B2D43EEA451E9F58F5C46429CC9432EC137973C5854571035926FC1B21B2EF98109B71A69F5D36DB4A537539FBB4BA09353298F2E165DD708',
  approverSignature:
    'AE0AD17D568142027CBE25DE0D58B83F91D2389FDF952E12039F095ABE7A21202024842B1316E22FF90BAA62135259A510B422DD22BAF75A6D328D2CEFC9BA0B',
  maxFee: '62400',
  deadline: '127629811496',
};

const problem = (changes: Partial<Record<keyof QslCardView, unknown>> = {}, id = CARD_ID) =>
  confirmedCardProblem(getFacade('testnet'), id, { ...CARD, ...changes } as QslCardView);
/** `hex` with its last digit changed. */
const altered = (hex: string) => hex.slice(0, -1) + (hex.endsWith('0') ? '1' : '0');

describe('confirmedCardProblem (TODO-072)', () => {
  it('accepts a real confirmed card, whatever the case of the ID', () => {
    expect(problem()).toBeUndefined();
    expect(problem({}, CARD_ID.toLowerCase())).toBeUndefined();
  });

  const notTheContent =
    'what the server returned is not the content of the card with this ID, or the card is not in the exact form symqsl makes';
  it.each<[string, Partial<Record<keyof QslCardView, unknown>>, string]>([
    ['another message', { messageHex: altered(CARD.messageHex!) }, notTheContent],
    ['another fee', { maxFee: '62401' }, notTheContent],
    ['another deadline', { deadline: '127629811497' }, notTheContent],
    ['another issuer', { issuerPublicKey: 'A'.repeat(64) }, notTheContent],
    ['another approver', { approverPublicKey: 'A'.repeat(64) }, notTheContent],
    [
      'swapped accounts',
      { issuerPublicKey: CARD.approverPublicKey, approverPublicKey: CARD.issuerPublicKey },
      notTheContent,
    ],
    [
      'another cosignature',
      { approverSignature: altered(CARD.approverSignature!) },
      "the approving account's signature does not verify",
    ],
    [
      "the issuer's signature as the approver's",
      { approverSignature: CARD.issuerSignature },
      "the approving account's signature does not verify",
    ],
    [
      'one account on both sides',
      { approverPublicKey: CARD.issuerPublicKey },
      'the issuing and the approving account are the same',
    ],
    [
      'another card ID in the answer',
      { aggregateTransactionHash: 'B'.repeat(64) },
      'the server returned a card with another ID',
    ],
    [
      'no approver signature',
      { approverSignature: undefined },
      "the server did not return the approving account's signature (a multisig account has none this command can check)",
    ],
  ])('refuses %s', (_name, changes, reason) => {
    expect(problem(changes)).toBe(reason);
  });

  it('refuses the right content under another ID', () => {
    expect(problem({ aggregateTransactionHash: 'B'.repeat(64) }, 'B'.repeat(64))).toBe(notTheContent);
  });

  it('refuses a look-alike ID that upper-cases to the right one', () => {
    // U+FB00 (the ligature ff) becomes "FF" in toUpperCase.
    const withLigature = (id: string) => id.replace('AC', '\uFB00');
    expect(problem({}, withLigature(CARD_ID))).toBe('the card ID is not 64 hex digits');
    expect(problem({ aggregateTransactionHash: withLigature(CARD_ID) })).toBe(
      'the server returned malformed card fields',
    );
  });

  // Anyone can put a victim's key on a card with any 64 bytes as its signature, hash and cosign that,
  // and hand out the resulting ID: everything then matches except the issuer's signature.
  it('refuses a card whose issuer never signed it, though the hash and the cosignature match', () => {
    const facade = getFacade('testnet');
    const approver = accountFromPrivateKey(facade, '2'.repeat(64));
    const aggregate = createQslAggregate({
      facade,
      senderPublicKey: new PublicKey(CARD.issuerPublicKey!),
      recipientPublicKey: approver.keyPair.publicKey,
      message: Uint8Array.from(Buffer.from(CARD.messageHex!, 'hex')),
      deadline: BigInt(CARD.deadline!),
    });
    aggregate.fee = new models.Amount(BigInt(CARD.maxFee!));
    aggregate.signature = new models.Signature(Uint8Array.from(Buffer.from('07'.repeat(64), 'hex')));
    const id = facade.hashTransaction(aggregate).toString();
    const signature = '07'.repeat(64);
    const forged = {
      aggregateTransactionHash: id,
      approverPublicKey: approver.keyPair.publicKey.toString(),
      issuerSignature: signature,
      approverSignature: SymbolFacade.cosignTransactionHash(
        approver.keyPair,
        new Hash256(id),
        true,
      ).signature.toString(),
    };
    expect(problem(forged, id)).toBe("the issuing account's signature does not verify");
    // The same card while pending: approve's check refuses it for the same reason.
    expect(
      verifyPendingQslCard({
        facade,
        aggregateTransactionHash: id,
        cosignerPublicKey: approver.keyPair.publicKey,
        fields: {
          aggregateTransactionHash: id,
          signerPublicKey: CARD.issuerPublicKey!,
          signature,
          maxFee: CARD.maxFee!,
          deadline: CARD.deadline!,
          message: CARD.messageHex!,
        },
      }),
    ).toEqual({ ok: false, reason: "the issuing station's signature does not verify" });
  });

  it('refuses a testnet card on mainnet: the seed is the one built in, not a reported one', () => {
    expect(confirmedCardProblem(getFacade('mainnet'), CARD_ID, { ...CARD, network: 'mainnet' })).toBe(notTheContent);
  });

  it.each(['issuerSignature', 'maxFee', 'deadline'] as const)(
    'says an answer without %s cannot be checked',
    (field) => {
      expect(problem({ [field]: undefined })).toContain('a symqsl server before 0.2.0');
    },
  );

  it.each([
    'issuerSignature',
    'approverSignature',
    'maxFee',
    'deadline',
    'messageHex',
    'issuerPublicKey',
    'approverPublicKey',
    'aggregateTransactionHash',
  ] as const)('refuses a malformed %s without throwing', (field) => {
    for (const value of [null, 5, {}, '', 'zz', '9'.repeat(40)]) expect(problem({ [field]: value })).toBeDefined();
  });
});
