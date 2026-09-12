import express, { type ErrorRequestHandler } from 'express';
import { qslRouter } from './routes/qsl.js';
import { SymbolRestError } from './symbol/restClient.js';

export function createApp() {
  const app = express();
  app.use(express.json());

  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  app.use('/qsl', qslRouter);

  const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
    console.error(error);
    const status = error instanceof SymbolRestError ? error.status : 502;
    res.status(status).json({ error: error instanceof Error ? error.message : 'Unknown error' });
  };
  app.use(handleError);

  return app;
}
