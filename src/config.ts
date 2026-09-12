import 'dotenv/config';

function envOr<T>(name: string, fallback: T): string | T {
  const value = process.env[name];
  return value === undefined || value === '' ? fallback : value;
}

export const config = {
  port: Number(envOr('PORT', 3000)),
  symbolNodeUrl: envOr('SYMBOL_NODE_URL', 'https://sym-test-01.opening-line.jp:3001'),
  hashLockAmountXym: Number(envOr('HASH_LOCK_AMOUNT_XYM', 10)),
  hashLockDurationBlocks: BigInt(envOr('HASH_LOCK_DURATION_BLOCKS', 5760)),
};
