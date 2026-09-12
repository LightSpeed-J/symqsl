import { getNetworkProperties, getTransactionFees } from './restClient.js';

// Currency mosaic id only changes on rare network-wide reconfigurations (or a full testnet
// reset), so a process-lifetime cache avoids a REST round trip per transaction.
let currencyMosaicIdCache: bigint | undefined;

export async function getCurrencyMosaicId(): Promise<bigint> {
  if (currencyMosaicIdCache === undefined) {
    const properties = await getNetworkProperties();
    currencyMosaicIdCache = BigInt(properties.chain.currencyMosaicId.replaceAll("'", ''));
  }
  return currencyMosaicIdCache;
}

// Deliberately not cached: the fee multiplier tracks network congestion and can change block to
// block, so each call fetches a fresh recommendation.
export async function getRecommendedFeeMultiplier(): Promise<bigint> {
  const fees = await getTransactionFees();
  return BigInt(Math.max(Math.ceil(fees.averageFeeMultiplier), fees.minFeeMultiplier, 1));
}
