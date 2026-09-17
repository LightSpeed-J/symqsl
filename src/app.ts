import express, { type ErrorRequestHandler } from 'express';
import { getNetworkParams } from './qsl/qslService.js';
import { qslRouter } from './routes/qsl.js';
import { ValidationError } from './routes/validation.js';
import { SymbolRestError } from './symbol/restClient.js';

export function createApp() {
  const app = express();
  // Signed transaction payloads (POST /qsl, POST /qsl/:hash/approve) top out at a few KB — a Symbol
  // transfer message caps at 1023 bytes, hex-encoded to ~2KB, plus aggregate/hash-lock overhead.
  // Explicitly capping well below express.json()'s 100kb default shrinks the blast radius of the
  // unauthenticated-relay resource-exhaustion risk tracked as R7/TODO-015.
  app.use(express.json({ limit: '20kb' }));

  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  app.get('/network/params', async (_req, res, next) => {
    try {
      res.json(await getNetworkParams());
    } catch (error) {
      next(error);
    }
  });
  app.use('/qsl', qslRouter);

  const handleError: ErrorRequestHandler = (error, _req, res, _next) => {
    console.error(error);
    let status = 502;
    const clientErrorStatus = (error as { status?: unknown }).status;
    if (error instanceof SymbolRestError) status = error.status;
    else if (error instanceof ValidationError) status = 400;
    // express.json() throws a SyntaxError with `status: 400` for malformed request bodies.
    else if (typeof clientErrorStatus === 'number' && clientErrorStatus >= 400 && clientErrorStatus < 500) {
      status = clientErrorStatus;
    }
    res.status(status).json({ error: error instanceof Error ? error.message : 'Unknown error' });
  };
  app.use(handleError);

  return app;
}
