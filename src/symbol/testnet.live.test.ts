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
import { addressHexToBase32 } from './address.js';
import { searchConfirmedTransactions } from './restClient.js';
import { getFacade } from '../../client/facade.js';
import { confirmedCardProblem } from '../../client/qslCard.js';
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

  it("bounds GET /callsigns/attestations' two searches by toHeight, inclusively", async () => {
    // The same filters as lookupAttestations, on whatever entry the node lists first. An exclusive
    // bound, or an empty answer to a combined filter, would hide a revocation without any error.
    interface Entry {
      meta: { height: string; hash?: string; aggregateHash?: string };
      transaction: { signerPublicKey: string; recipientAddress?: string };
    }
    const search = async (filter: Record<string, string>) =>
      (await searchConfirmedTransactions(filter, 100)).data as Entry[];
    const hashOf = (entry: Entry) => entry.meta.hash ?? entry.meta.aggregateHash;
    for (const kind of [{ type: '16724' }, { type: '16708', embedded: 'true' }]) {
      const [known] = await search({ ...kind, toHeight: '3892814' });
      const { signerPublicKey, recipientAddress } = known.transaction;
      const filter = {
        ...kind,
        signerPublicKey,
        ...(recipientAddress === undefined ? {} : { recipientAddress: addressHexToBase32(recipientAddress) }),
      };
      const height = Number(known.meta.height);
      expect(height).toBeLessThanOrEqual(3892814);
      const upTo = await search({ ...filter, toHeight: String(height) });
      expect(upTo.map(hashOf)).toContain(hashOf(known));
      const before = await search({ ...filter, toHeight: String(height - 1) });
      expect(before.map(hashOf)).not.toContain(hashOf(known));
    }
  });

  it('reads a confirmed card as approved, with both accounts', async () => {
    const card = await getQslCard(CONFIRMED_CARD);
    expect(card).toMatchObject({ state: 'approved', confirmedAtHeight: '3892814' });
    expect(card).toHaveProperty('issuerPublicKey', expect.stringMatching(/^[0-9A-F]{64}$/));
    expect(card).toHaveProperty('approverPublicKey', expect.stringMatching(/^[0-9A-F]{64}$/));
    // The node's answer carries what `get` needs to check both signatures (TODO-072).
    expect(confirmedCardProblem(getFacade('testnet'), CONFIRMED_CARD, card)).toBeUndefined();
  });
});
