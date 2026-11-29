// `symqsl --version` reports the project's one version line: the repository's package.json and the
// standalone CLI package's (packaging/cli/package.json) must agree (TODO-069).
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const versionOf = (path: string): unknown =>
  (JSON.parse(readFileSync(join(REPO_ROOT, path), 'utf8')) as { version?: unknown }).version;

const runCli = (...args: string[]) =>
  promisify(execFile)(process.execPath, ['--import', 'tsx', join(REPO_ROOT, 'client', 'cli.ts'), ...args], {
    cwd: REPO_ROOT,
  });

describe('CLI version', () => {
  it('is the same in the repository and the standalone CLI package', () => {
    expect(versionOf('package.json')).toBe(versionOf('packaging/cli/package.json'));
  });

  it('is printed by --version', async () => {
    const { stdout } = await runCli('--version');
    expect(stdout).toBe(`symqsl ${String(versionOf('package.json'))}\n`);
  });

  it('refuses other arguments with --version', async () => {
    await expect(runCli('--version', 'x')).rejects.toThrow('--version takes no other arguments');
  });

  it('refuses --version after a command', async () => {
    await expect(runCli('outbox', '--version')).rejects.toThrow('--version must be used alone');
  });
});
