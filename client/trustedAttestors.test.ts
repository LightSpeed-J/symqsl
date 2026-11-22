import { chmodSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { distrustAttestor, loadTrustedAttestors, trustAttestor, trustedAttestorsPath } from './trustedAttestors.js';

const tempPath = () => join(mkdtempSync(join(tmpdir(), 'symqsl-attestors-')), 'attestors.json');

describe('trusted attestors (TODO-023)', () => {
  it('adds, updates and removes attestors', () => {
    const path = tempPath();
    expect(loadTrustedAttestors(path)).toEqual([]);
    trustAttestor(path, { publicKey: 'a'.repeat(64), name: 'Club A' });
    trustAttestor(path, { publicKey: 'A'.repeat(64), name: 'Club A (leaked)', cutoffHeight: 123n });
    expect(loadTrustedAttestors(path)).toEqual([
      { publicKey: 'A'.repeat(64), name: 'Club A (leaked)', cutoffHeight: 123n },
    ]);
    expect(distrustAttestor(path, 'a'.repeat(64))).toBe(true);
    expect(distrustAttestor(path, 'a'.repeat(64))).toBe(false);
    expect(loadTrustedAttestors(path)).toEqual([]);
  });

  it('refuses bad keys or names, and a file others can write', () => {
    const path = tempPath();
    expect(() => trustAttestor(path, { publicKey: 'x', name: 'n' })).toThrow('64 hex');
    expect(() => trustAttestor(path, { publicKey: 'A'.repeat(64), name: 'x‮' })).toThrow('printable ASCII');
    trustAttestor(path, { publicKey: 'A'.repeat(64), name: 'Club A' });
    if (process.platform !== 'win32') {
      chmodSync(path, 0o666);
      expect(() => loadTrustedAttestors(path)).toThrow('writable by others');
    }
  });

  it('keeps one file per network', () => {
    process.env.SYMQSL_TRUSTED_ATTESTORS_FILE = '/tmp/t';
    try {
      expect(trustedAttestorsPath('mainnet')).toBe('/tmp/t.mainnet');
    } finally {
      delete process.env.SYMQSL_TRUSTED_ATTESTORS_FILE;
    }
  });
});
