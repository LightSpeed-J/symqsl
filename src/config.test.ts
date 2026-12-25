import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// config.ts skips `.env` under vitest (TODO-056), so these run it in a process of its own.
describe('.env', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'symqsl-config-'));
    writeFileSync(join(directory, '.env'), 'PORT=39417\nAUTH_MODE=required\nPUBLIC_AUTHORITY=example.test\n');
  });
  afterEach(() => rmSync(directory, { recursive: true }));

  const load = (env: Record<string, string>): unknown => {
    const configUrl = pathToFileURL(fileURLToPath(new URL('./config.ts', import.meta.url))).href;
    const script = `const { config } = await import(${JSON.stringify(configUrl)});
      console.log('RESULT' + JSON.stringify([config.port, config.authMode]));`;
    const output = execFileSync(
      process.execPath,
      ['--import', import.meta.resolve('tsx'), '--input-type=module', '-e', script],
      { cwd: directory, encoding: 'utf8', env: { PATH: process.env.PATH ?? '', ...env } },
    );
    return JSON.parse(/^RESULT(.*)$/m.exec(output)?.[1] ?? 'null');
  };

  it('is read from the working directory', () => {
    expect(load({})).toEqual([39417, 'required']);
  });

  it('never wins over the real environment, and DOTENV_* variables change nothing (dotenv 18)', () => {
    const stray = { DOTENV_OVERRIDE: 'true', DOTENV_PATH: '/nonexistent', DOTENV_ENCODING: 'nonsense' };
    expect(load({ ...stray, PORT: '39418' })).toEqual([39418, 'required']);
  });
});
