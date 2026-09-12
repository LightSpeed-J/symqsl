import express, { type ErrorRequestHandler } from 'express';
import { qslRouter } from './routes/qsl.js';
import { ValidationError } from './routes/validation.js';
import { SymbolRestError } from './symbol/restClient.js';

export function createApp() {
  const app = express();
  app.use(express.json());

  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  app.use('/qsl', qslRouter);

  const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
    console.error(error);
    let status = 502;
    if (error instanceof SymbolRestError) status = error.status;
    else if (error instanceof ValidationError) status = 400;
    res.status(status).json({ error: error instanceof Error ? error.message : 'Unknown error' });
  };
  app.use(handleError);

  return app;
}
