import { defineConfig } from 'vitest/config';

// `npm run test:live` (TODO-086): only the *.live.test.ts files, which reach the live testnet node on
// purpose. Run weekly and by hand by .github/workflows/live-testnet.yml, never as a gate.
export default defineConfig({
  test: {
    include: ['**/*.live.test.ts'],
    testTimeout: 30_000,
  },
});
