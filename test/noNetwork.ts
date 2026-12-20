import { afterAll, afterEach, expect } from 'vitest';

// Vitest setup for `npm test` (TODO-086): a test may reach this machine only (the app under test,
// local fixtures). Any other address fails at once, so a test that forgot to mock the Symbol REST
// Gateway fails everywhere instead of passing or failing with the live node's health. Checks
// against the real testnet belong in *.live.test.ts files (`npm run test:live`). This keeps honest
// tests honest; it is not a security boundary (a test is code and can reach anything another way,
// and a redirect from this machine is not re-checked).
const realFetch = globalThis.fetch;
// Code under test may catch the refusal (e.g. to answer 502), so attempts are also counted and fail
// the test afterwards, or the file when they came from hooks or module code outside any test.
let refused: string[] = [];

function isLoopbackHostname(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(hostname);
}

function requestUrl(input: Parameters<typeof fetch>[0]): URL {
  if (input instanceof URL) return input;
  return new URL(typeof input === 'string' ? input : input.url);
}

// async, like the real fetch: a bad URL becomes a rejected promise, not a synchronous throw.
globalThis.fetch = async (input, init) => {
  const url = requestUrl(input);
  if (!isLoopbackHostname(url.hostname)) {
    refused.push(url.origin);
    throw new Error(
      `A test tried to reach ${url.origin}: mock it, or move the check to a *.live.test.ts file (TODO-086)`,
    );
  }
  return realFetch(input, init);
};

function expectNoneRefused(): void {
  const attempts = refused;
  refused = [];
  expect(attempts, 'requests to other machines (mock them, TODO-086)').toEqual([]);
}

afterEach(expectNoneRefused);
afterAll(expectNoneRefused);
