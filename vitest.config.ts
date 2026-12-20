import { configDefaults, defineConfig } from 'vitest/config';

// `npm test`: no test reaches anything but this machine (test/noNetwork.ts, TODO-086). Checks
// against the live testnet are *.live.test.ts files, run by `npm run test:live` (vitest.live.config.ts).
export default defineConfig({
  test: {
    setupFiles: ['test/noNetwork.ts'],
    exclude: [...configDefaults.exclude, '**/*.live.test.ts'],
  },
});
