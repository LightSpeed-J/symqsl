import 'dotenv/config';

function requireEnvOr<T>(name: string, fallback: T): string | T {
  const value = process.env[name];
  return value === undefined || value === '' ? fallback : value;
}

export const config = {
  port: Number(requireEnvOr('PORT', 3000)),
  symbolNodeUrl: requireEnvOr('SYMBOL_NODE_URL', 'https://sym-test-01.opening-line.jp:3001'),
  hashLockAmountXym: Number(requireEnvOr('HASH_LOCK_AMOUNT_XYM', 10)),
  hashLockDurationBlocks: BigInt(requireEnvOr('HASH_LOCK_DURATION_BLOCKS', 5760)),
};
