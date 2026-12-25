import { describe, expect, it } from 'vitest';
import type { NetworkParams } from './apiClient.js';
import { getFacade } from './facade.js';
import {
  DEFAULT_SPENDING_LIMITS,
  SpendingLimitError,
  assertTotalFeeWithinLimit,
  checkNetworkParams,
  formatXym,
  loosenedLimits,
  loosenedLimitsError,
  parseXymAmount,
  spendingLimitsFromFlags,
} from './spendingLimits.js';
import { accountFromPrivateKey, buildHashLockTransaction, buildQslAggregateBonded } from './transactionBuilder.js';

const TYPICAL_PARAMS: NetworkParams = {
  currencyMosaicId: '8286958291218910158',
  feeMultiplier: '100',
  hashLockAmountXym: 10,
  hashLockDurationBlocks: '5760',
  maxApprovalWindowHours: 47,
  blockGenerationTargetSeconds: 30,
  network: 'testnet',
};

describe('loosened limits (TODO-067)', () => {
  const loose = spendingLimitsFromFlags({
    'max-fee-xym': '1.000001',
    'max-hash-lock-xym': '11',
    'max-hash-lock-duration-blocks': '5761',
    'min-hash-lock-duration-blocks': '1439',
  });
  const strict = spendingLimitsFromFlags({
    'max-fee-xym': '0.5',
    'max-hash-lock-xym': '10',
    'max-hash-lock-duration-blocks': '5000',
    'min-hash-lock-duration-blocks': '2000',
  });

  it('counts only limits looser than the defaults', () => {
    expect(loosenedLimits(loose)).toEqual([
      '--max-fee-xym',
      '--max-hash-lock-xym',
      '--max-hash-lock-duration-blocks',
      '--min-hash-lock-duration-blocks',
    ]);
    expect(loosenedLimits(strict)).toEqual([]);
    expect(loosenedLimits(DEFAULT_SPENDING_LIMITS)).toEqual([]);
  });

  it('refuses them on mainnet without a terminal, and nowhere else', () => {
    const mainnet = { network: 'mainnet' as const, interactive: false, agentShell: false };
    expect(loosenedLimitsError({ ...mainnet, limits: loose })).toMatch(
      /--max-fee-xym.* only in an interactive terminal/,
    );
    expect(loosenedLimitsError({ ...mainnet, limits: strict })).toBeUndefined();
    expect(loosenedLimitsError({ ...mainnet, limits: loose, interactive: true })).toBeUndefined();
    expect(loosenedLimitsError({ ...mainnet, limits: loose, network: 'testnet' })).toBeUndefined();
  });

  it("refuses them in an AI assistant's shell even at a terminal, but not the default limits", () => {
    const agent = { network: 'mainnet' as const, interactive: true, agentShell: true };
    expect(loosenedLimitsError({ ...agent, limits: loose })).toMatch(/AI assistant.*--max-fee-xym.*your own terminal/);
    expect(loosenedLimitsError({ ...agent, limits: DEFAULT_SPENDING_LIMITS })).toBeUndefined();
    expect(loosenedLimitsError({ ...agent, limits: loose, network: 'testnet' })).toBeUndefined();
  });
});

describe('parseXymAmount / formatXym', () => {
  it('parses decimal XYM exactly into micro-XYM', () => {
    expect(parseXymAmount('10', 'x')).toBe(10_000_000n);
    expect(parseXymAmount('0.5', 'x')).toBe(500_000n);
    expect(parseXymAmount('10.000001', 'x')).toBe(10_000_001n);
  });

  it('rejects negative, non-numeric, exponent, and over-precise amounts', () => {
    for (const bad of ['-1', 'abc', '1e3', '0.0000001', '', '1.']) {
      expect(() => parseXymAmount(bad, 'x')).toThrow('x must be');
    }
  });

  it('formats micro-XYM back to XYM', () => {
    expect(formatXym(10_000_000n)).toBe('10 XYM');
    expect(formatXym(1_500_000n)).toBe('1.5 XYM');
    expect(formatXym(52_800n)).toBe('0.0528 XYM');
  });
});

describe('spendingLimitsFromFlags', () => {
  it('falls back to the defaults', () => {
    expect(spendingLimitsFromFlags({})).toEqual(DEFAULT_SPENDING_LIMITS);
  });

  it('honors explicit flags', () => {
    expect(
      spendingLimitsFromFlags({
        'max-fee-xym': '2.5',
        'max-hash-lock-xym': '20',
        'max-hash-lock-duration-blocks': '100',
        'min-hash-lock-duration-blocks': '10',
      }),
    ).toEqual({
      maxTotalFeeMicroXym: 2_500_000n,
      maxHashLockMicroXym: 20_000_000n,
      maxHashLockDurationBlocks: 100n,
      minHashLockDurationBlocks: 10n,
    });
  });

  it('rejects malformed flag values', () => {
    expect(() => spendingLimitsFromFlags({ 'max-hash-lock-duration-blocks': '1.5' })).toThrow(
      '--max-hash-lock-duration-blocks must be',
    );
  });
});

describe('checkNetworkParams', () => {
  it('accepts typical testnet parameters under the default limits', () => {
    expect(checkNetworkParams(TYPICAL_PARAMS, DEFAULT_SPENDING_LIMITS)).toEqual({
      currencyMosaicId: 8286958291218910158n,
      feeMultiplier: 100n,
      hashLockMicroXym: 10_000_000n,
      hashLockDurationBlocks: 5760n,
      maxApprovalWindowHours: 47,
      blockGenerationTargetSeconds: 30,
      maxMessageSize: 1024,
    });
  });

  it("uses the server's message limit only to lower Symbol's default 1024", () => {
    const check = (maxMessageSize: number) =>
      checkNetworkParams({ ...TYPICAL_PARAMS, maxMessageSize }, DEFAULT_SPENDING_LIMITS).maxMessageSize;
    expect(check(512)).toBe(512);
    expect(check(4096)).toBe(1024);
    expect(() => check(0)).toThrow('maxMessageSize');
  });

  it('refuses a server whose node is on a different network than the user chose', () => {
    expect(() => checkNetworkParams({ ...TYPICAL_PARAMS, network: 'mainnet' }, DEFAULT_SPENDING_LIMITS)).toThrow(
      'on "mainnet", but this command is for testnet',
    );
    expect(() =>
      checkNetworkParams({ ...TYPICAL_PARAMS, network: 'testnet' }, DEFAULT_SPENDING_LIMITS, 'mainnet'),
    ).toThrow('on "testnet", but this command is for mainnet');
    // A server that does not name its network is refused for either network (TODO-064 (7)).
    const { network: _omitted, ...unnamed } = TYPICAL_PARAMS;
    expect(() => checkNetworkParams(unnamed, DEFAULT_SPENDING_LIMITS)).toThrow('did not say which Symbol network');
    expect(() => checkNetworkParams(unnamed, DEFAULT_SPENDING_LIMITS, 'mainnet')).toThrow('did not say');
    expect(
      checkNetworkParams({ ...TYPICAL_PARAMS, network: 'mainnet' }, DEFAULT_SPENDING_LIMITS, 'mainnet').feeMultiplier,
    ).toBe(100n);
  });

  it('refuses a hash lock amount above the limit', () => {
    expect(() =>
      checkNetworkParams({ ...TYPICAL_PARAMS, hashLockAmountXym: 10.000001 }, DEFAULT_SPENDING_LIMITS),
    ).toThrow(SpendingLimitError);
  });

  it('refuses a hash lock duration above the limit', () => {
    expect(() =>
      checkNetworkParams({ ...TYPICAL_PARAMS, hashLockDurationBlocks: '5761' }, DEFAULT_SPENDING_LIMITS),
    ).toThrow(SpendingLimitError);
  });

  it('refuses a hash lock duration below the minimum (would forfeit the bond before approval)', () => {
    expect(() =>
      checkNetworkParams({ ...TYPICAL_PARAMS, hashLockDurationBlocks: '1' }, DEFAULT_SPENDING_LIMITS),
    ).toThrow('below the 1440-block minimum');
  });

  it('rejects malformed server values instead of coercing them', () => {
    const malformed: Partial<NetworkParams>[] = [
      { feeMultiplier: '-1' },
      { feeMultiplier: '1e9' },
      { currencyMosaicId: '0x72C0212E67A08BCE' },
      { hashLockAmountXym: Number.NaN },
      { hashLockAmountXym: -10 },
      { hashLockDurationBlocks: 'forever' },
      { maxApprovalWindowHours: 0 },
      { blockGenerationTargetSeconds: 1.5 },
    ];
    for (const override of malformed) {
      expect(() => checkNetworkParams({ ...TYPICAL_PARAMS, ...override }, DEFAULT_SPENDING_LIMITS)).toThrow();
    }
  });
});

describe('assertTotalFeeWithinLimit', () => {
  function totalFeeAt(feeMultiplier: bigint): bigint {
    const facade = getFacade();
    const sender = accountFromPrivateKey(facade, '1'.repeat(64));
    const recipient = accountFromPrivateKey(facade, '2'.repeat(64));
    const aggregate = buildQslAggregateBonded({
      facade,
      senderKeyPair: sender.keyPair,
      recipientPublicKeyHex: recipient.keyPair.publicKey.toString(),
      qslData: {
        fromCallsign: 'QA1ZZZ',
        toCallsign: 'QA2YYY',
        qsoDateTimeUtc: '2026-09-12T10:00:00Z',
        band: '7MHz',
        mode: 'CW',
        rstSent: '599',
        rstReceived: '599',
        comment: 'x'.repeat(800),
      },
      feeMultiplier,
      approvalHours: 47,
    });
    const hashLock = buildHashLockTransaction({
      facade,
      senderKeyPair: sender.keyPair,
      aggregateTransactionHash: aggregate.hash,
      currencyMosaicId: 1n,
      lockedAmountMicroXym: 10_000_000n,
      durationBlocks: 5760n,
      feeMultiplier,
    });
    return aggregate.fee + hashLock.fee;
  }

  it('lets a near-max-size card through at a typical fee multiplier', () => {
    expect(() => assertTotalFeeWithinLimit(totalFeeAt(100n), DEFAULT_SPENDING_LIMITS)).not.toThrow();
  });

  it('refuses the fee an inflated, server-supplied fee multiplier would produce', () => {
    expect(() => assertTotalFeeWithinLimit(totalFeeAt(100_000n), DEFAULT_SPENDING_LIMITS)).toThrow(SpendingLimitError);
  });
});
