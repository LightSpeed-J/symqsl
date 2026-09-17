import { afterEach, describe, expect, it } from 'vitest';
import { readPrivateKey } from './keyInput.js';

const ENV_VAR_NAME = 'SYMQSL_TEST_PRIVATE_KEY';

describe('readPrivateKey', () => {
  afterEach(() => {
    delete process.env[ENV_VAR_NAME];
  });

  it('trims the environment variable value, matching the interactive masked prompt path', async () => {
    // Regression test for a Medium security finding (security-critic, 2026-09-13): the interactive
    // masked prompt already trimmed its answer (`resolve(answer.trim())`), but the env-var path did
    // not — a stray trailing newline or space (easy to pick up from a copy-paste into a `.env` file
    // or `export` statement) would silently produce a different, invalid key.
    process.env[ENV_VAR_NAME] = `  ${'a'.repeat(64)}  \n`;
    const key = await readPrivateKey(ENV_VAR_NAME, 'Private key');
    expect(key).toBe('a'.repeat(64));
  });
});
