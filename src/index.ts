import { config } from './config.js';
import { createApp } from './app.js';

const app = createApp();

app.listen(config.port, () => {
  console.log(`symqsl API listening on port ${config.port} (Symbol node: ${config.symbolNodeUrl})`);
});
