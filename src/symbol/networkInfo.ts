import { getNetworkProperties, getNodeTime, getTransactionFees } from './restClient.js';

// Currency mosaic id and generation hash seed only change on rare network-wide reconfigurations
// (or a full testnet reset), so a process-lifetime cache avoids a REST round trip per transaction.
let currencyMosaicIdCache: bigint | undefined;
let generationHashSeedCache: Buffer | undefined;

export async function getCurrencyMosaicId(): Promise<bigint> {
  if (currencyMosaicIdCache === undefined) {
    const properties = await getNetworkProperties();
    currencyMosaicIdCache = BigInt(properties.chain.currencyMosaicId.replaceAll("'", ''));
  }
  return currencyMosaicIdCache;
}

const GENERATION_HASH_SEED_PATTERN = /^[0-9a-fA-F]{64}$/;

/** The network's generation hash seed, which every transaction hash and signature commits to. */
export async function getGenerationHashSeed(): Promise<Buffer> {
  if (generationHashSeedCache === undefined) {
    const properties = await getNetworkProperties();
    const seedHex = (properties.network?.generationHashSeed ?? '').replaceAll("'", '');
    if (!GENERATION_HASH_SEED_PATTERN.test(seedHex)) {
      throw new Error(`Symbol node returned a missing or malformed network.generationHashSeed: "${seedHex}"`);
    }
    generationHashSeedCache = Buffer.from(seedHex, 'hex');
  }
  return generationHashSeedCache;
}

const DECIMAL_PATTERN = /^\d+$/;

/**
 * The node's current network time (ms since the network's epoch) — the clock transaction deadlines
 * are measured against. Fetched fresh; deliberately not the server's own clock, which may drift.
 */
export async function getNetworkTimeMs(): Promise<bigint> {
  const time = await getNodeTime();
  const value = time.communicationTimestamps?.sendTimestamp ?? '';
  if (!DECIMAL_PATTERN.test(value)) {
    throw new Error(`Symbol node returned a missing or malformed communicationTimestamps.sendTimestamp: "${value}"`);
  }
  return BigInt(value);
}

/** The network's current minimum fee multiplier (fetched fresh, like the recommended one below). */
export async function getMinFeeMultiplier(): Promise<bigint> {
  const fees = await getTransactionFees();
  return BigInt(Math.max(Math.ceil(fees.minFeeMultiplier), 0));
}

// Deliberately not cached: the fee multiplier tracks network congestion and can change block to
// block, so each call fetches a fresh recommendation.
export async function getRecommendedFeeMultiplier(): Promise<bigint> {
  const fees = await getTransactionFees();
  return BigInt(Math.max(Math.ceil(fees.averageFeeMultiplier), fees.minFeeMultiplier, 1));
}
