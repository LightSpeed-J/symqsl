import { getNetworkProperties, getTransactionFees } from './restClient.js';

// Currency mosaic id and fee multiplier only change on rare network-wide reconfigurations
// (or a full testnet reset), so a process-lifetime cache avoids a REST round trip per transaction.
let currencyMosaicIdCache: bigint | undefined;

export async function getCurrencyMosaicId(): Promise<bigint> {
  if (currencyMosaicIdCache === undefined) {
    const properties = await getNetworkProperties();
    currencyMosaicIdCache = BigInt(properties.chain.currencyMosaicId.replaceAll("'", ''));
  }
  return currencyMosaicIdCache;
}

export async function getRecommendedFeeMultiplier(): Promise<bigint> {
  const fees = await getTransactionFees();
  return BigInt(Math.max(Math.ceil(fees.averageFeeMultiplier), fees.minFeeMultiplier, 1));
}
