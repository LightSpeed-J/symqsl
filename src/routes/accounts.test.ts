import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { createAccountRegistry } from '../auth/accountRegistry.js';
import { FixedWindowRateLimiter } from '../auth/rateLimiter.js';
import { registrationChallengeMessage } from '../http/signatureBase.js';
import { createAccountsRouter } from './accounts.js';
import { ValidationError } from './validation.js';

function generateKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyHex = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');
  return { publicKeyHex, privateKey };
}

function sign(privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'], message: string): string {
  return cryptoSign(null, Buffer.from(message), privateKey).toString('hex');
}

function startServer(rateLimitPerMinute = 1000): { server: Server; baseUrl: Promise<string> } {
  const accountRegistry = createAccountRegistry(':memory:', 300);
  const rateLimiter = new FixedWindowRateLimiter(rateLimitPerMinute);
  const app = express();
  app.use(express.json());
  app.use('/accounts', createAccountsRouter({ accountRegistry, rateLimiter }));
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    let status = 500;
    if (error instanceof ValidationError) status = 400;
    else if (typeof (error as { status?: unknown }).status === 'number') status = (error as { status: number }).status;
    res.status(status).json({ error: error instanceof Error ? error.message : 'Unknown error' });
  });

  const server = app.listen(0);
  const baseUrl = new Promise<string>((resolve) => {
    server.on('listening', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
  });
  return { server, baseUrl };
}

function stopServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

describe('accounts router', () => {
  let server: Server | undefined;

  afterEach(async () => {
    if (server) {
      await stopServer(server);
      server = undefined;
    }
  });

  it('registers and confirms a new account', async () => {
    const started = startServer();
    server = started.server;
    const baseUrl = await started.baseUrl;
    const { publicKeyHex, privateKey } = generateKeyPair();

    const registerRes = await fetch(`${baseUrl}/accounts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ publicKey: publicKeyHex }),
    });
    expect(registerRes.status).toBe(201);
    const challenge = (await registerRes.json()) as { challengeId: string; nonce: string };

    const confirmRes = await fetch(`${baseUrl}/accounts/${challenge.challengeId}/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ signature: sign(privateKey, registrationChallengeMessage(challenge)) }),
    });
    expect(confirmRes.status).toBe(200);
    expect(await confirmRes.json()).toEqual({ publicKey: publicKeyHex, tier: 'free', status: 'active' });
  });

  it('returns 409 when registering an already-active public key', async () => {
    const started = startServer();
    server = started.server;
    const baseUrl = await started.baseUrl;
    const { publicKeyHex, privateKey } = generateKeyPair();

    const first = await fetch(`${baseUrl}/accounts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ publicKey: publicKeyHex }),
    });
    const challenge = (await first.json()) as { challengeId: string; nonce: string };
    await fetch(`${baseUrl}/accounts/${challenge.challengeId}/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ signature: sign(privateKey, registrationChallengeMessage(challenge)) }),
    });

    const second = await fetch(`${baseUrl}/accounts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ publicKey: publicKeyHex }),
    });
    expect(second.status).toBe(409);
  });

  it('returns 404 for confirming an unknown challenge id', async () => {
    const started = startServer();
    server = started.server;
    const baseUrl = await started.baseUrl;

    const res = await fetch(`${baseUrl}/accounts/deadbeef/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ signature: '00'.repeat(64) }),
    });
    expect(res.status).toBe(404);
  });

  it('returns 400 for a wrong signature on a fresh challenge', async () => {
    const started = startServer();
    server = started.server;
    const baseUrl = await started.baseUrl;
    const { publicKeyHex } = generateKeyPair();
    const { privateKey: wrongPrivateKey } = generateKeyPair();

    const registerRes = await fetch(`${baseUrl}/accounts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ publicKey: publicKeyHex }),
    });
    const challenge = (await registerRes.json()) as { challengeId: string; nonce: string };

    const confirmRes = await fetch(`${baseUrl}/accounts/${challenge.challengeId}/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ signature: sign(wrongPrivateKey, registrationChallengeMessage(challenge)) }),
    });
    expect(confirmRes.status).toBe(400);
  });

  it('rate-limits POST /:challengeId/confirm', async () => {
    // Regression test for a High security finding (security-critic, TODO-028 round 1): this
    // endpoint originally had no rate-limit guard at all, unlike its POST / sibling — reachable by
    // construction without any established identity, doing real SQLite/Ed25519 work per call.
    const started = startServer(1);
    server = started.server;
    const baseUrl = await started.baseUrl;

    const first = await fetch(`${baseUrl}/accounts/deadbeef/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ signature: '00'.repeat(64) }),
    });
    const second = await fetch(`${baseUrl}/accounts/deadbeef/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ signature: '00'.repeat(64) }),
    });

    expect(first.status).not.toBe(429);
    expect(second.status).toBe(429);
  });

  it('returns 400 for a malformed publicKey', async () => {
    const started = startServer();
    server = started.server;
    const baseUrl = await started.baseUrl;

    const res = await fetch(`${baseUrl}/accounts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ publicKey: 'not-hex' }),
    });
    expect(res.status).toBe(400);
  });
});
