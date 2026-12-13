// The standalone CLI bundles symqsl's stand-in for symbol-crypto-wasm-node (packaging/cli/stub/,
// TODO-068 (6)) instead of the upstream package. These tests keep the stand-in in step with what
// symbol-sdk imports from it, and check that it can never be used for signing by mistake.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const STUB = join(REPO_ROOT, 'packaging', 'cli', 'stub', 'symbol-crypto-wasm-node');
const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));
const loadStub = async (): Promise<Record<string, unknown>> =>
  (await import(pathToFileURL(join(STUB, 'index.js')).href)) as Record<string, unknown>;

// The names symbol-sdk's WebAssembly binding imports (src/impl/ed25519_wasm.js).
const importedBySdk = (): string[] => {
  const source = readFileSync(
    join(dirname(createRequire(import.meta.url).resolve('symbol-sdk')), 'impl', 'ed25519_wasm.js'),
    'utf8',
  );
  const match = /import\s*\{([^}]*)\}\s*from\s*'symbol-crypto-wasm-node'/.exec(source);
  if (match?.[1] === undefined) throw new Error('symbol-sdk no longer imports symbol-crypto-wasm-node this way');
  return match[1]
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '')
    .sort();
};

describe('symbol-crypto-wasm-node stand-in', () => {
  it('exports exactly the names symbol-sdk imports', async () => {
    expect(Object.keys(await loadStub()).sort()).toEqual(importedBySdk());
  });

  it('keeps the name and version of the package it replaces in the repository lockfile', () => {
    const lock = readJson(join(REPO_ROOT, 'package-lock.json')) as {
      packages: Record<string, { version: string }>;
    };
    const manifest = readJson(join(STUB, 'package.json')) as { name: string; version: string };
    expect(manifest.name).toBe('symbol-crypto-wasm-node');
    expect(manifest.version).toBe(lock.packages['node_modules/symbol-crypto-wasm-node']?.version);
  });

  it('has the upstream HashMode values', async () => {
    // The upstream package (installed in the repository for symbol-sdk's tests), loaded by file URL.
    const upstreamUrl = pathToFileURL(createRequire(import.meta.url).resolve('symbol-crypto-wasm-node')).href;
    const upstream = (await import(upstreamUrl)) as { HashMode: unknown };
    expect((await loadStub()).HashMode).toEqual(upstream.HashMode);
  });

  it('throws from every function instead of signing, deriving or verifying', async () => {
    const stub = await loadStub();
    const functions = Object.entries(stub).filter(([, value]) => typeof value === 'function');
    expect(functions.map(([name]) => name).sort()).toEqual([
      'crypto_private_sign',
      'crypto_private_verify',
      'crypto_sign_keypair',
    ]);
    for (const [name, value] of functions) {
      expect(() => (value as () => unknown)()).toThrow(`symbol-crypto-wasm-node.${name} is not available`);
    }
  });
});
