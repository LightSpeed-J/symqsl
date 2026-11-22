import { config } from './config.js';
import { createApp } from './app.js';

const app = createApp();

app.listen(config.port, config.host, () => {
  console.log(
    `symqsl API listening on ${config.host}:${config.port} (Symbol node: ${config.symbolNodeUrl}, AUTH_MODE=${config.authMode})`,
  );
  // config.ts skips .env under vitest; outside tests that would silently drop its settings.
  if (process.env.VITEST !== undefined) console.warn('VITEST is set, so .env was NOT read');
});
