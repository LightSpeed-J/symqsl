import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from './app.js';

/** Starts `createApp()` on an ephemeral port and returns its base URL. */
function startServer(): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = createApp().listen(0, () => {
      const { port } = server.address() as AddressInfo;
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

function stopServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

describe('createApp request body size limit', () => {
  let server: Server | undefined;

  afterEach(async () => {
    if (server) {
      await stopServer(server);
      server = undefined;
    }
  });

  it('rejects a request body over the configured limit with 413, without reaching route validation', async () => {
    // Regression test for a Low security finding (security-critic, 2026-09-13): `express.json()`
    // previously used its 100kb default, well beyond the few KB a signed transaction payload
    // actually needs, widening the blast radius of the unauthenticated-relay resource-exhaustion
    // risk tracked as R7/TODO-015.
    const started = await startServer();
    server = started.server;
    const oversizedPayload = JSON.stringify({ signedAggregatePayload: 'a'.repeat(30 * 1024) });

    const res = await fetch(`${started.baseUrl}/qsl`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: oversizedPayload,
    });

    expect(res.status).toBe(413);
  });

  it('accepts a well-formed small body and proceeds to normal request validation (not 413)', async () => {
    const started = await startServer();
    server = started.server;

    const res = await fetch(`${started.baseUrl}/qsl`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });

    // Missing required fields -> 400 (ValidationError), never 413: confirms the limit doesn't
    // interfere with ordinary, correctly-sized requests.
    expect(res.status).toBe(400);
  });
});
