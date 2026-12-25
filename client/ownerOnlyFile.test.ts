import { chmodSync, mkdirSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { readOwnerOnlyFile, recordFilePath, recordOverrideNote, writeOwnerOnlyFile } from './ownerOnlyFile.js';

const posix = process.platform !== 'win32';

describe('recordOverrideNote (TODO-067)', () => {
  afterEach(() => vi.unstubAllEnvs());
  const note = () => recordOverrideNote('SYMQSL_X_FILE', 'known-callsigns', 'mainnet');

  it('says when the environment moved the file, and by which variable', () => {
    vi.stubEnv('SYMQSL_X_FILE', '');
    vi.stubEnv('XDG_CONFIG_HOME', '');
    expect(note()).toBeUndefined();
    // Moving the home folder itself is the same trick (Windows takes it from USERPROFILE).
    if (posix) {
      vi.stubEnv('HOME', '/elsewhere');
      expect(note()).toMatch(/elsewhere.* \(HOME is set\)/);
      vi.unstubAllEnvs();
      vi.stubEnv('SYMQSL_X_FILE', '');
    }
    vi.stubEnv('XDG_CONFIG_HOME', join(userInfo().homedir, '.config'));
    expect(note()).toBeUndefined();
    vi.stubEnv('XDG_CONFIG_HOME', '/elsewhere');
    expect(note()).toMatch(/elsewhere.* for your known callsigns \(XDG_CONFIG_HOME is set\)/);
    vi.stubEnv('SYMQSL_X_FILE', '/other');
    expect(note()).toMatch(/other\.mainnet.* \(SYMQSL_X_FILE is set\)/);
  });
});

describe('ownerOnlyFile', () => {
  it('writes atomically and owner-only, creating the folder owner-only', () => {
    const folder = join(mkdtempSync(join(tmpdir(), 'symqsl-oof-')), 'new');
    const path = join(folder, 'f.json');
    writeOwnerOnlyFile(path, 'hello');
    expect(readFileSync(path, 'utf8')).toBe('hello');
    expect(readOwnerOnlyFile(path)).toBe('hello');
    if (posix) {
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(statSync(folder).mode & 0o777).toBe(0o700);
    }
  });

  it('is undefined for a missing file, but refuses one in a folder others can write', () => {
    const folder = mkdtempSync(join(tmpdir(), 'symqsl-oof-'));
    expect(readOwnerOnlyFile(join(folder, 'missing.json'))).toBeUndefined();
    if (posix) {
      chmodSync(folder, 0o777);
      expect(() => readOwnerOnlyFile(join(folder, 'missing.json'))).toThrow('writable by others');
    }
  });

  it('refuses something that is not a regular file', () => {
    const folder = mkdtempSync(join(tmpdir(), 'symqsl-oof-'));
    mkdirSync(join(folder, 'dir'), { mode: 0o700 });
    expect(() => readOwnerOnlyFile(join(folder, 'dir'))).toThrow();
  });

  it('puts one file per network under XDG_CONFIG_HOME', () => {
    const saved = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = '/x';
    try {
      expect(recordFilePath('SYMQSL_UNSET_FOR_TEST', 'outbox', 'testnet')).toBe('/x/symqsl/outbox-testnet.json');
    } finally {
      if (saved === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = saved;
    }
  });
});
