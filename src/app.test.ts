import { gzipSync } from 'node:zlib';
import { createPublicKey, generateKeyPairSync, randomBytes, sign as cryptoSign } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CreateAppOverrides } from './app.js';
import { createApp } from './app.js';
import { getTransactionStatus, SymbolRestError } from './symbol/restClient.js';
import { computeContentDigestHeader } from './http/contentDigest.js';
import { buildSignatureBase, formatSignatureInputValue } from './http/signatureBase.js';
import { getFacade } from '../client/facade.js';
import {
  accountFromPrivateKey,
  buildHashLockTransaction,
  buildQslAggregateBonded,
} from '../client/transactionBuilder.js';

// GET /qsl/:hash asks the node for the transaction's status; answer "still pending" here so no
// test reaches the node (TODO-086).
vi.mock('./symbol/restClient.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./symbol/restClient.js')>()),
  getTransactionStatus: vi.fn(() => Promise.resolve({ group: 'partial' })),
}));

/** The authority the test servers answer to and the test signatures name (TODO-029). */
const TEST_AUTHORITY = 'symqsl.test';

/** Starts `createApp()` on an ephemeral port and returns its base URL. Defaults the account
 * registry to an in-memory SQLite database so tests never touch the real filesystem (production's
 * default `./data/accounts.sqlite` is only appropriate outside tests). */
function startServer(overrides: CreateAppOverrides = {}): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = createApp({
      accountRegistryDbPath: ':memory:',
      publicAuthority: TEST_AUTHORITY,
      ...overrides,
    }).listen(0, () => {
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

/** Builds a genuinely valid set of RFC-9421-subset headers for `method`/`path`/`body`, exercising
 * the same shared `src/http/signatureBase.ts` the real client (`client/httpSignature.ts`) uses —
 * this is what actually needs to agree byte-for-byte between client and server, independent of
 * which side happens to call it. */
function buildValidSignatureHeaders(method: string, path: string, body: string): Record<string, string> {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const keyid = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');
  const contentDigest = computeContentDigestHeader(Buffer.from(body));
  const params = {
    created: Math.floor(Date.now() / 1000),
    nonce: randomBytes(18).toString('base64'),
    keyid,
    alg: 'ed25519' as const,
  };
  const base = buildSignatureBase({ method, authority: TEST_AUTHORITY, path, contentDigest, params });
  const signature = cryptoSign(null, Buffer.from(base), privateKey);

  return {
    'Content-Digest': contentDigest,
    'Signature-Input': `sig1=${formatSignatureInputValue(params)}`,
    Signature: `sig1=:${signature.toString('base64')}:`,
  };
}

/**
 * A relay stub's controls: the stub calls `entered()` and then waits for `held`. `reachedRelay`
 * resolves once a request is inside the relay (holding its slots), so a test sends its second
 * request only then — no fixed sleep for a slow CI machine to race (TODO-035 (3)).
 */
function relayGate() {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let entered!: () => void;
  const reachedRelay = new Promise<void>((resolve) => (entered = resolve));
  return { held, release, entered, reachedRelay };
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
  it('refuses a compressed request body with 415 instead of inflating it', async () => {
    // Hardening after GHSA-27r3-jxmh-p828 (body-parser DoS via trailing bytes after a compressed
    // body): no symqsl client compresses, so decompression is kept out of the attack surface.
    const started = await startServer();
    server = started.server;

    const res = await fetch(`${started.baseUrl}/qsl`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' },
      body: gzipSync(JSON.stringify({})),
    });

    expect(res.status).toBe(415);
  });
});

describe('createApp request signature authentication (TODO-028)', () => {
  let server: Server | undefined;

  afterEach(async () => {
    if (server) {
      await stopServer(server);
      server = undefined;
    }
  });

  it('observation mode (default): an unsigned POST /qsl still reaches normal validation, never 401', async () => {
    const started = await startServer(); // authMode defaults to config.authMode ("observation")
    server = started.server;

    const res = await fetch(`${started.baseUrl}/qsl`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(400); // ValidationError for missing fields, not 401
  });

  it('required mode: a POST /qsl with no signature headers is rejected with a generic 401', async () => {
    const started = await startServer({ authMode: 'required' });
    server = started.server;

    const res = await fetch(`${started.baseUrl}/qsl`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('Authentication failed');
  });

  it('required mode: a bad signature is rejected with the exact same generic 401 message (no info leak)', async () => {
    const started = await startServer({ authMode: 'required' });
    server = started.server;
    const body = JSON.stringify({});
    const headers = buildValidSignatureHeaders('POST', '/qsl', body);
    headers.Signature = headers.Signature.slice(0, -3) + 'AAA:'; // corrupt the signature

    const res = await fetch(`${started.baseUrl}/qsl`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body,
    });

    expect(res.status).toBe(401);
    const responseBody = (await res.json()) as { error: string };
    expect(responseBody.error).toBe('Authentication failed');
  });

  it('required mode: a genuinely valid signature passes auth and reaches normal validation (regression for req.path vs req.originalUrl)', async () => {
    const started = await startServer({ authMode: 'required' });
    server = started.server;
    const body = JSON.stringify({});
    const headers = buildValidSignatureHeaders('POST', '/qsl', body);

    const res = await fetch(`${started.baseUrl}/qsl`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body,
    });

    // If the middleware built `@path` from the mount-relative `req.path` ("/") instead of
    // `req.originalUrl` ("/qsl"), this genuinely valid signature would fail verification and this
    // would come back 401 instead of reaching the normal 400 (missing fields) response.
    expect(res.status).toBe(400);
  });

  it('required mode: a full replay cache refuses new signed requests with 503 instead of forgetting a nonce', async () => {
    const started = await startServer({ authMode: 'required', nonceCacheMaxEntries: 1 });
    server = started.server;
    const body = JSON.stringify({});
    const post = () =>
      fetch(`${started.baseUrl}/qsl`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...buildValidSignatureHeaders('POST', '/qsl', body) },
        body,
      });

    expect((await post()).status).toBe(400); // recorded, then normal validation
    const refused = await post();
    expect(refused.status).toBe(503);
    expect(refused.headers.get('retry-after')).toBe('122');
    expect(((await refused.json()) as { error: string }).error).toBe('Server busy; retry later');
  });

  it('required mode: one source over its share of the replay cache gets 429, not everyone 503', async () => {
    // 200 in all gives each source (here 127.0.0.1) a share of 2.
    const started = await startServer({ authMode: 'required', nonceCacheMaxEntries: 200 });
    server = started.server;
    const body = JSON.stringify({});
    const post = () =>
      fetch(`${started.baseUrl}/qsl`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...buildValidSignatureHeaders('POST', '/qsl', body) },
        body,
      });

    expect((await post()).status).toBe(400);
    expect((await post()).status).toBe(400);
    const refused = await post();
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe('122');
  });

  it('observation mode: a full replay cache lets the request through unauthenticated, as other failures do', async () => {
    const started = await startServer({ authMode: 'observation', nonceCacheMaxEntries: 1 });
    server = started.server;
    const body = JSON.stringify({});
    const post = () =>
      fetch(`${started.baseUrl}/qsl`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...buildValidSignatureHeaders('POST', '/qsl', body) },
        body,
      });

    expect((await post()).status).toBe(400);
    expect((await post()).status).toBe(400);
  });

  it('GET /qsl/:hash stays unauthenticated regardless of AUTH_MODE', async () => {
    const started = await startServer({ authMode: 'required' });
    server = started.server;

    const res = await fetch(`${started.baseUrl}/qsl/${'a'.repeat(64)}`);

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ state: 'awaiting_approval' });
  });
});

describe('createApp rate limiting', () => {
  let server: Server | undefined;

  afterEach(async () => {
    if (server) {
      await stopServer(server);
      server = undefined;
    }
  });

  it('returns 429 once the per-minute budget is exceeded', async () => {
    const started = await startServer({ rateLimitPerMinute: 1 });
    server = started.server;
    const requestInit = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) };

    const first = await fetch(`${started.baseUrl}/qsl`, requestInit);
    const second = await fetch(`${started.baseUrl}/qsl`, requestInit);

    expect(first.status).not.toBe(429);
    expect(second.status).toBe(429);
  });

  it('gives POST /qsl and POST /accounts independent budgets (regression: they must not share one limiter instance)', async () => {
    // Regression test for a Low security finding (security-critic, TODO-028 round 1): app.ts
    // originally passed the *same* FixedWindowRateLimiter instance to both routers, so an
    // anonymous (IP-keyed) caller's /qsl and /accounts traffic silently shared one budget. Fixed by
    // constructing two separate instances — this test exercises the real createApp() wiring (not a
    // hand-built router, as src/routes/accounts.test.ts uses) to catch a future regression where
    // that separation is accidentally undone.
    const started = await startServer({ rateLimitPerMinute: 1 });
    server = started.server;
    const qslRequestInit = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    };
    const accountsRequestInit = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ publicKey: 'a'.repeat(64) }),
    };

    const qslResponse = await fetch(`${started.baseUrl}/qsl`, qslRequestInit); // exhausts /qsl's budget
    const accountsResponse = await fetch(`${started.baseUrl}/accounts`, accountsRequestInit);

    expect(qslResponse.status).not.toBe(429);
    expect(accountsResponse.status).not.toBe(429); // unaffected by /qsl's exhausted budget
  });
});

/** A genuine client-built POST /qsl body (exactly as `client/cli.ts`'s `create` builds it). */
function buildQslSubmission(senderPrivateKey = '1'.repeat(64), qsoDateTimeUtc = '2026-09-12T10:00:00Z') {
  const facade = getFacade();
  const sender = accountFromPrivateKey(facade, senderPrivateKey);
  const recipient = accountFromPrivateKey(facade, '2'.repeat(64));
  const aggregate = buildQslAggregateBonded({
    facade,
    senderKeyPair: sender.keyPair,
    recipientPublicKeyHex: recipient.keyPair.publicKey.toString(),
    qslData: {
      fromCallsign: 'QA1ZZZ',
      toCallsign: 'QA2YYY',
      qsoDateTimeUtc,
      band: '7MHz',
      mode: 'CW',
      rstSent: '599',
      rstReceived: '599',
    },
    feeMultiplier: 100n,
    approvalHours: 47,
  });
  const hashLock = buildHashLockTransaction({
    facade,
    senderKeyPair: sender.keyPair,
    aggregateTransactionHash: aggregate.hash,
    currencyMosaicId: 1n,
    lockedAmountMicroXym: 10_000_000n,
    durationBlocks: 5760n,
    feeMultiplier: 100n,
  });
  return {
    body: {
      signedHashLockPayload: JSON.parse(hashLock.payloadJson) as unknown,
      signedAggregatePayload: JSON.parse(aggregate.payloadJson) as unknown,
      aggregateTransactionHash: aggregate.hash,
      hashLockTransactionHash: hashLock.hash,
    },
    submissionContextProvider: () =>
      Promise.resolve({
        generationHashSeed: Buffer.from(facade.network.generationHashSeed.bytes),
        minFeeMultiplier: 100n,
        currencyMosaicId: 1n,
        hashLockAmountMicroXym: 10_000_000n,
        hashLockDurationBlocks: 5760n,
        networkTimeMs: BigInt(facade.now().timestamp),
        limits: {
          maxTransactionLifetimeMs: 86_400_000n,
          maxBondedTransactionLifetimeMs: 172_800_000n,
          blockGenerationTargetMs: 30_000n,
        },
        maxMessageSize: 1024,
        network: 'testnet',
        hashLockConfirmed: false,
      }),
  };
}

describe('createApp POST /qsl submission checks (TODO-015)', () => {
  let server: Server | undefined;

  afterEach(async () => {
    if (server) {
      await stopServer(server);
      server = undefined;
    }
  });

  async function postQsl(overrides: CreateAppOverrides, body: unknown, headers: Record<string, string> = {}) {
    const started = await startServer(overrides);
    server = started.server;
    const raw = JSON.stringify(body);
    return fetch(`${started.baseUrl}/qsl`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: raw,
    });
  }

  it('answers 503 with Retry-After, without relaying anything, once no creation slot is free', async () => {
    // A total cap of 0 means "every slot is taken": exercises the 503 path deterministically. The
    // submission is genuine so it passes validation; with no slot, relayQslCard (the only code that
    // talks to the Symbol node) is never called.
    const { body, submissionContextProvider } = buildQslSubmission();
    const res = await postQsl({ maxConcurrentQslCreations: 0, submissionContextProvider }, body);
    expect(res.status).toBe(503);
    expect(res.headers.get('retry-after')).toBe('30');
  });

  it('answers 400 for an inconsistent submission, before any concurrency slot is considered', async () => {
    const { body, submissionContextProvider } = buildQslSubmission();
    const res = await postQsl(
      { maxConcurrentQslCreations: 0, submissionContextProvider },
      { ...body, aggregateTransactionHash: 'A'.repeat(64) },
    );
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain('aggregateTransactionHash does not match');
  });

  it('answers 400 when a signature-verified request carries payloads signed by a different key', async () => {
    // buildValidSignatureHeaders signs with a fresh node:crypto key, never the payloads' signer.
    const { body, submissionContextProvider } = buildQslSubmission();
    const started = await startServer({ authMode: 'required', submissionContextProvider });
    server = started.server;
    const raw = JSON.stringify(body);
    const res = await fetch(`${started.baseUrl}/qsl`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...buildValidSignatureHeaders('POST', '/qsl', raw) },
      body: raw,
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain('authenticated request signer');
  });

  it('tells the relay whether the hash lock is already confirmed, so a resubmission skips re-announcing it', async () => {
    const seen: (boolean | undefined)[] = [];
    const { body, submissionContextProvider } = buildQslSubmission();
    const relay: CreateAppOverrides['relayQslCard'] = (input, options) => {
      seen.push(options?.hashLockConfirmed);
      return Promise.resolve({
        aggregateTransactionHash: input.aggregateTransactionHash,
        hashLockTransactionHash: input.hashLockTransactionHash,
      });
    };
    for (const hashLockConfirmed of [false, true]) {
      const res = await postQsl(
        {
          relayQslCard: relay,
          submissionContextProvider: async (input) => ({
            ...(await submissionContextProvider(input)),
            hashLockConfirmed,
          }),
        },
        body,
      );
      expect(res.status).toBe(202);
      await stopServer(server!);
      server = undefined;
    }
    expect(seen).toEqual([false, true]);
  });

  it('answers 409 to a replay of an in-flight submission, and frees the hash lock once the first settles', async () => {
    const { held, release, entered, reachedRelay } = relayGate();
    const { body, submissionContextProvider } = buildQslSubmission();
    const started = await startServer({
      submissionContextProvider,
      relayQslCard: async (input) => {
        entered();
        await held;
        return {
          aggregateTransactionHash: input.aggregateTransactionHash,
          hashLockTransactionHash: input.hashLockTransactionHash,
        };
      },
    });
    server = started.server;
    const init = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };

    const first = fetch(`${started.baseUrl}/qsl`, init);
    await reachedRelay;
    const replay = await fetch(`${started.baseUrl}/qsl`, init);
    expect(replay.status).toBe(409);

    release();
    expect((await first).status).toBe(202);
    const afterwards = await fetch(`${started.baseUrl}/qsl`, init); // in-flight entry cleared in `finally`
    expect(afterwards.status).toBe(202);
  });

  it('answers 503 once one signer holds its per-signer share, while the total cap still has room', async () => {
    const { held, release, entered, reachedRelay } = relayGate();
    const first = buildQslSubmission();
    // Same signer, different card: a distinct hash lock, so it is not a 409 duplicate.
    const second = buildQslSubmission('1'.repeat(64), '2026-09-12T11:00:00Z');
    const started = await startServer({
      maxConcurrentQslCreationsPerSigner: 1,
      submissionContextProvider: first.submissionContextProvider,
      relayQslCard: async (input) => {
        entered();
        await held;
        return {
          aggregateTransactionHash: input.aggregateTransactionHash,
          hashLockTransactionHash: input.hashLockTransactionHash,
        };
      },
    });
    server = started.server;
    const post = (body: unknown) =>
      fetch(`${started.baseUrl}/qsl`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

    const holding = post(first.body);
    await reachedRelay;
    const blocked = await post(second.body);
    expect(blocked.status).toBe(503);

    release();
    expect((await holding).status).toBe(202);
  });
});

/** A genuine detached cosignature over `parentHash` (an Ed25519 signature over its 32 bytes). */
function buildCosignature(parentHash: string, privateKey = generateKeyPairSync('ed25519').privateKey) {
  const publicKey = createPublicKey(privateKey);
  return {
    version: '0',
    signerPublicKey: publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex'),
    signature: cryptoSign(null, Buffer.from(parentHash, 'hex'), privateKey).toString('hex'),
    parentHash,
  };
}

describe('createApp limits that a free new signing key cannot escape (G6 review 2026-11-15)', () => {
  let server: Server | undefined;

  afterEach(async () => {
    if (server) {
      await stopServer(server);
      server = undefined;
    }
  });

  async function start(overrides: CreateAppOverrides) {
    const started = await startServer(overrides);
    server = started.server;
    return started.baseUrl;
  }

  function postJson(url: string, body: unknown, headers: Record<string, string> = {}) {
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  }

  it('limits signed requests per source IP, even when each is signed with a new key', async () => {
    const baseUrl = await start({ authMode: 'required', rateLimitPerMinute: 100, signedRequestsPerIpPerMinute: 2 });
    const statuses = [];
    for (let i = 0; i < 3; i += 1) {
      const raw = JSON.stringify({});
      const res = await fetch(`${baseUrl}/qsl`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...buildValidSignatureHeaders('POST', '/qsl', raw) },
        body: raw,
      });
      statuses.push(res.status);
    }
    expect(statuses).toEqual([400, 400, 429]);
  });

  it('charges the per-IP budget before checking the signature, so junk signatures are limited too', async () => {
    const baseUrl = await start({ authMode: 'required', signedRequestsPerIpPerMinute: 2 });
    const statuses = [];
    for (let i = 0; i < 3; i += 1) {
      statuses.push((await postJson(`${baseUrl}/qsl`, {}, { Signature: 'sig1=:AAAA:' })).status);
    }
    expect(statuses).toEqual([401, 401, 429]);
  });

  it('spends the process-wide POST /qsl budget only on submissions that pass the cached-value checks', async () => {
    const first = buildQslSubmission();
    const second = buildQslSubmission('1'.repeat(64), '2026-09-12T11:00:00Z');
    let freshContextFetches = 0;
    const baseUrl = await start({
      qslCreationsPerMinute: 1,
      submissionContextProvider: (input) => {
        freshContextFetches += 1;
        return first.submissionContextProvider(input);
      },
      relayQslCard: (input) =>
        Promise.resolve({
          aggregateTransactionHash: input.aggregateTransactionHash,
          hashLockTransactionHash: input.hashLockTransactionHash,
        }),
    });
    const junk = { ...first.body, aggregateTransactionHash: 'A'.repeat(64) };
    expect((await postJson(`${baseUrl}/qsl`, junk)).status).toBe(400);
    expect((await postJson(`${baseUrl}/qsl`, junk)).status).toBe(400);
    expect((await postJson(`${baseUrl}/qsl`, first.body)).status).toBe(202);
    const fetchesBefore = freshContextFetches;
    expect((await postJson(`${baseUrl}/qsl`, second.body)).status).toBe(429);
    // The refused one fetched only the cached part (the test provider stands in for both parts).
    expect(freshContextFetches - fetchesBefore).toBe(1);
  });

  it('answers 503 once one source IP holds its share of relays, even for a different signer', async () => {
    const { held, release, entered, reachedRelay } = relayGate();
    const first = buildQslSubmission();
    const other = buildQslSubmission('3'.repeat(64));
    const baseUrl = await start({
      maxConcurrentQslCreationsPerIp: 1,
      submissionContextProvider: first.submissionContextProvider,
      relayQslCard: async (input) => {
        entered();
        await held;
        return {
          aggregateTransactionHash: input.aggregateTransactionHash,
          hashLockTransactionHash: input.hashLockTransactionHash,
        };
      },
    });
    const holding = postJson(`${baseUrl}/qsl`, first.body);
    await reachedRelay;
    const blocked = await postJson(`${baseUrl}/qsl`, other.body);
    expect(blocked.status).toBe(503);
    release();
    expect((await holding).status).toBe(202);
  });

  it('refuses an approval signed by someone other than the authenticated request signer', async () => {
    const hash = 'D'.repeat(64);
    const baseUrl = await start({ authMode: 'required', qslApprovalsPerMinute: 0 });
    const body = JSON.stringify({ cosignature: buildCosignature(hash) });
    const path = `/qsl/${hash}/approve`;
    const res = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...buildValidSignatureHeaders('POST', path, body) },
      body,
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain('authenticated request signer');
  });
});

describe('createApp read-only web UI (TODO-031)', () => {
  let server: Server | undefined;

  afterEach(async () => {
    if (server) {
      await stopServer(server);
      server = undefined;
    }
  });

  it('serves the page and its script with a strict CSP', async () => {
    const started = await startServer();
    server = started.server;
    const page = await fetch(`${started.baseUrl}/`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');
    expect(page.headers.get('content-security-policy')).toContain("script-src 'self'");
    expect(page.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await page.text()).toContain('<script type="module" src="app.js">');
    const script = await fetch(`${started.baseUrl}/app.js`);
    expect(script.status).toBe(200);
    expect(script.headers.get('content-type')).toContain('javascript');
    expect(script.headers.get('content-security-policy')).toContain("default-src 'none'");
  });

  it('can be turned off, leaving only the API', async () => {
    const started = await startServer({ webUiEnabled: false });
    server = started.server;
    expect((await fetch(`${started.baseUrl}/`)).status).toBe(404);
    expect((await fetch(`${started.baseUrl}/health`)).status).toBe(200);
  });

  it('sends the same security headers on API responses', async () => {
    const started = await startServer();
    server = started.server;
    const health = await fetch(`${started.baseUrl}/health`);
    expect(health.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(health.headers.get('x-content-type-options')).toBe('nosniff');
    expect(health.headers.get('referrer-policy')).toBe('no-referrer');
  });
});

describe('error log', () => {
  afterEach(() => vi.restoreAllMocks());

  it('writes one printable line, without a stack trace, for a request it refuses (TODO-073)', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { server, baseUrl } = await startServer();
    try {
      const response = await fetch(`${baseUrl}/callsigns/claims`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        // V8 quotes this body, ESC and newline included, in its error message.
        body: '"\u001b[31m\nxx"',
      });
      expect(response.status).toBe(400);
    } finally {
      server.close();
    }
    const lines = warn.mock.calls.filter(([line]) => String(line).startsWith('POST /callsigns/claims answered 400: '));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toHaveLength(1);
    expect(lines[0]?.[0]).toMatch(/^[\x20-\x7e]{1,760}$/);
    expect(error).not.toHaveBeenCalled();
  });

  it('keeps what the Symbol node answered, in one line, when its 4xx is passed on (TODO-090)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.mocked(getTransactionStatus).mockRejectedValueOnce(
      new SymbolRestError(429, 'the Symbol node answered HTTP 429', 'GET /transactionStatus/AA: slow\ndown', 429),
    );
    const { server, baseUrl } = await startServer();
    const path = `/qsl/${'A'.repeat(64)}`;
    try {
      expect((await fetch(`${baseUrl}${path}?secret=1`)).status).toBe(429);
    } finally {
      server.close();
    }
    expect(warn).toHaveBeenCalledWith(
      `GET ${path} answered 429: SymbolRestError: the Symbol node answered HTTP 429 ` +
        '(GET /transactionStatus/AA: slow?down)',
    );
  });

  it('still logs the whole error when the server itself fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failure = new Error('something broke');
    vi.mocked(getTransactionStatus).mockRejectedValueOnce(failure);
    const { server, baseUrl } = await startServer();
    try {
      const response = await fetch(`${baseUrl}/qsl/${'A'.repeat(64)}`);
      expect(response.status).toBeGreaterThanOrEqual(500);
    } finally {
      server.close();
    }
    expect(error).toHaveBeenCalledWith(failure);
  });
});
