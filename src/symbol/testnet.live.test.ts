import { describe, expect, it } from 'vitest';
import {
  getCurrencyMosaicId,
  getDeadlineLimits,
  getGenerationHashSeed,
  getMaxMessageSize,
  getMinFeeMultiplier,
  getNetworkIdentifier,
  getNetworkTimeMs,
  getRecommendedFeeMultiplier,
} from './networkInfo.js';
import { getQslCard } from '../qsl/qslService.js';

// `npm run test:live` only (vitest.live.config.ts, TODO-086): checks that the live testnet node
// (an exported SYMBOL_NODE_URL, else the default in src/config.ts; .env is not read under vitest)
// still answers in the shapes this server parses. A failure here means the node or its API changed,
// or the node is down; it never gates a push or a pull request. Values are the public SYMBOL
// testnet's: if the testnet is reset, replace them (and the card below, e.g. with one from a new
// TODO-002-style run).

/** A QSL card confirmed in the end-to-end run of 2026-11-15 (TODO-002), at height 3892814. */
const CONFIRMED_CARD = 'A506CED4165ED3E9F6ED56EB2B2E66A6860E24EF0A58BDE35132B41DA75273CC';

describe('live SYMBOL testnet node (TODO-086)', () => {
  it('reports the testnet and its fixed network values', async () => {
    expect(await getNetworkIdentifier()).toBe('testnet');
    expect((await getGenerationHashSeed()).toString('hex').toUpperCase()).toBe(
      '49D6E1CE276A85B70EAFE52349AACCA389302E7A9754BCF1221E79494FC665A4',
    );
    // /network/properties writes it with apostrophe digit-group separators; see networkInfo.ts.
    expect(await getCurrencyMosaicId()).toBe(0x72c0212e67a08bcen);
    expect(await getMaxMessageSize()).toBe(1024);
  });

  it('gives deadline limits, network time and fee multipliers in the expected ranges', async () => {
    const limits = await getDeadlineLimits();
    expect(limits.blockGenerationTargetMs).toBeGreaterThan(0n);
    expect(limits.maxTransactionLifetimeMs).toBeGreaterThan(0n);
    expect(limits.maxBondedTransactionLifetimeMs).toBeGreaterThanOrEqual(limits.maxTransactionLifetimeMs);
    expect(await getNetworkTimeMs()).toBeGreaterThan(0n);
    const minimum = await getMinFeeMultiplier();
    expect(minimum).toBeGreaterThanOrEqual(0n);
    expect(await getRecommendedFeeMultiplier()).toBeGreaterThanOrEqual(minimum);
  });

  it('reads a confirmed card as approved, with both accounts', async () => {
    const card = await getQslCard(CONFIRMED_CARD);
    expect(card).toMatchObject({ state: 'approved', confirmedAtHeight: '3892814' });
    expect(card).toHaveProperty('issuerPublicKey', expect.stringMatching(/^[0-9A-F]{64}$/));
    expect(card).toHaveProperty('approverPublicKey', expect.stringMatching(/^[0-9A-F]{64}$/));
  });
});
