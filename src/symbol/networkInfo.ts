import { getNetworkProperties, getNodeTime, getTransactionFees } from './restClient.js';

// Currency mosaic id and generation hash seed only change on rare network-wide reconfigurations
// (or a full testnet reset), so a process-lifetime cache avoids a REST round trip per transaction.
let currencyMosaicIdCache: bigint | undefined;
let generationHashSeedCache: Buffer | undefined;
let deadlineLimitsCache: { value: DeadlineLimits; fetchedAtWallMs: number; fetchedAtMonotonicMs: number } | undefined;
let maxMessageSizeCache: number | undefined;
let networkIdentifierCache: SymbolNetwork | undefined;
// Unlike the seed or mosaic id, a stale deadline limit would fail into lost bonds rather than
// failed signatures, so it is re-read hourly instead of cached for the process lifetime. It is
// re-read once an hour has passed on either clock, or the wall clock went back: the monotonic one
// alone misses time the host spent suspended, the wall one alone can be stepped back.
const DEADLINE_LIMITS_TTL_MS = 3_600_000;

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

/** The network's deadline-related settings, in milliseconds (TODO-040). */
export interface DeadlineLimits {
  maxTransactionLifetimeMs: bigint;
  maxBondedTransactionLifetimeMs: bigint;
  blockGenerationTargetMs: bigint;
}

function deadlineLimitsExpired(cache: { fetchedAtWallMs: number; fetchedAtMonotonicMs: number }): boolean {
  const wallElapsed = Date.now() - cache.fetchedAtWallMs;
  const monotonicElapsed = performance.now() - cache.fetchedAtMonotonicMs;
  return wallElapsed < 0 || wallElapsed >= DEADLINE_LIMITS_TTL_MS || monotonicElapsed >= DEADLINE_LIMITS_TTL_MS;
}

const DURATION_UNITS_MS: Record<string, bigint> = { ms: 1n, s: 1000n, m: 60_000n, h: 3_600_000n, d: 86_400_000n };
const DURATION_PATTERN = /^(\d+)(ms|s|m|h|d)$/;

/** Parses a catapult config duration such as "48h", "30s" or "2d" (apostrophe digit separators allowed). */
export function parseConfigDuration(value: string | undefined, name: string): bigint {
  const match = DURATION_PATTERN.exec((value ?? '').replaceAll("'", ''));
  if (!match) throw new Error(`Symbol node returned a missing or malformed ${name}: "${value ?? ''}"`);
  return BigInt(match[1]) * DURATION_UNITS_MS[match[2]];
}

/**
 * Read from the node's `/network/properties` rather than assumed, because a wrong value here
 * would make every aggregate deadline the server accepts one the node later rejects — after the
 * hash lock confirmed, so every card's bond would be forfeited (security-critic finding, TODO-040
 * round 1). Fails closed if any is missing. Cached for an hour (on either clock; see DEADLINE_LIMITS_TTL_MS).
 */
export async function getDeadlineLimits(): Promise<DeadlineLimits> {
  if (deadlineLimitsCache === undefined || deadlineLimitsExpired(deadlineLimitsCache)) {
    const properties = await getNetworkProperties();
    const value: DeadlineLimits = {
      maxTransactionLifetimeMs: parseConfigDuration(
        properties.chain.maxTransactionLifetime,
        'chain.maxTransactionLifetime',
      ),
      maxBondedTransactionLifetimeMs: parseConfigDuration(
        properties.plugins?.aggregate?.maxBondedTransactionLifetime,
        'plugins.aggregate.maxBondedTransactionLifetime',
      ),
      blockGenerationTargetMs: parseConfigDuration(
        properties.chain.blockGenerationTargetTime,
        'chain.blockGenerationTargetTime',
      ),
    };
    deadlineLimitsCache = { value, fetchedAtWallMs: Date.now(), fetchedAtMonotonicMs: performance.now() };
  }
  return deadlineLimitsCache.value;
}

// Symbol's default `plugins.transfer.maxMessageSize`, used only when the node does not report one.
export const DEFAULT_MAX_MESSAGE_SIZE = 1024;

/**
 * The largest transfer message (bytes) the network accepts. A QSL card whose message is larger is
 * rejected by the node only after its hash lock confirmed, forfeiting the bond (TODO-037), so
 * `POST /qsl` checks it up front and `GET /network/params` hands it to the CLI. Falls back to
 * Symbol's default when the node omits it; fails closed when it is present but malformed.
 */
export async function getMaxMessageSize(): Promise<number> {
  if (maxMessageSizeCache === undefined) {
    const properties = await getNetworkProperties();
    const raw = properties.plugins?.transfer?.maxMessageSize;
    if (raw === undefined) {
      maxMessageSizeCache = DEFAULT_MAX_MESSAGE_SIZE;
    } else {
      const value = raw.replaceAll("'", '');
      if (!DECIMAL_PATTERN.test(value)) {
        throw new Error(`Symbol node returned a malformed plugins.transfer.maxMessageSize: "${raw}"`);
      }
      maxMessageSizeCache = Number(value);
    }
  }
  return maxMessageSizeCache;
}

export type SymbolNetwork = 'mainnet' | 'testnet';

/** The address/header network byte of each Symbol network. */
export const NETWORK_BYTES: Record<SymbolNetwork, number> = { mainnet: 0x68, testnet: 0x98 };

// catapult names the networks "mainnet"/"testnet"; older configurations used "public"/"public-test".
const NETWORK_IDENTIFIERS: Record<string, SymbolNetwork> = {
  mainnet: 'mainnet',
  public: 'mainnet',
  testnet: 'testnet',
  'public-test': 'testnet',
};

/**
 * Which Symbol network the configured node belongs to (`network.identifier`). The CLI refuses to
 * build transactions unless this matches the network its user explicitly chose (TODO-002 (12)).
 */
export async function getNetworkIdentifier(): Promise<SymbolNetwork> {
  if (networkIdentifierCache === undefined) {
    const properties = await getNetworkProperties();
    const raw = properties.network?.identifier ?? '';
    const network = NETWORK_IDENTIFIERS[raw];
    if (network === undefined) {
      throw new Error(`Symbol node returned a missing or unknown network.identifier: "${raw}"`);
    }
    networkIdentifierCache = network;
  }
  return networkIdentifierCache;
}
