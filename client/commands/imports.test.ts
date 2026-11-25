// The read-only commands must never load key reading or signing (TODO-066, design study §5.1,
// internal design §6.11). ESLint bans direct imports; this test follows the whole graph of runtime
// imports from every module in client/commands/, so an indirect route (a helper that imports a
// signer) fails too. Type-only imports are skipped: they are erased from the emitted JavaScript.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const CLIENT = resolve(import.meta.dirname, '..');
const REPO = resolve(CLIENT, '..');
const FORBIDDEN = [
  'keyInput.ts',
  'httpSignature.ts',
  'signedApi.ts',
  'transactionBuilder.ts',
  'attestationBuilder.ts',
  'cli.ts',
].map((name) => join(CLIENT, name));

// `import … from '…'` and `export … from '…'`, with whether the whole statement is type-only.
const STATIC_IMPORT = /^\s*(import|export)\s+(type\s+)?[^;]*?\sfrom\s+'([^']+)';/gms;
const SIDE_EFFECT_IMPORT = /^\s*import\s+'([^']+)';/gm;
// Any other way to load a module at runtime: import(), require(), createRequire().
const DYNAMIC_IMPORT = /\bimport\s*\(|\brequire\s*\(|\bcreateRequire\b/;

/** The local modules `file` loads at runtime (relative specifiers only; packages are not followed). */
function runtimeImports(file: string): string[] {
  const source = readFileSync(file, 'utf8');
  const specifiers = [
    ...[...source.matchAll(STATIC_IMPORT)].filter((match) => match[2] === undefined).map((match) => match[3]),
    ...[...source.matchAll(SIDE_EFFECT_IMPORT)].map((match) => match[1]),
  ];
  return specifiers
    .filter((specifier) => specifier.startsWith('.'))
    .map((specifier) => resolve(dirname(file), specifier.replace(/\.js$/, '.ts')));
}

/** Every local module reachable from `entry`, with the path that reached it. */
function reachable(entry: string): Map<string, string[]> {
  const seen = new Map<string, string[]>([[entry, [entry]]]);
  const queue = [entry];
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    for (const next of runtimeImports(file)) {
      if (seen.has(next)) continue;
      seen.set(next, [...(seen.get(file) ?? []), next]);
      queue.push(next);
    }
  }
  return seen;
}

const commandModules = readdirSync(import.meta.dirname)
  .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
  .map((name) => join(import.meta.dirname, name));

describe('client/commands/ runtime imports (TODO-066)', () => {
  it('finds the command modules', () => {
    expect(commandModules.map((file) => relative(REPO, file)).sort()).toEqual([
      'client/commands/common.ts',
      'client/commands/get.ts',
      'client/commands/lookup.ts',
      'client/commands/outbox.ts',
      'client/commands/pending.ts',
    ]);
  });

  it.each(commandModules.map((file) => [relative(REPO, file), file]))(
    '%s never reaches key reading or signing, nor a dynamic import',
    (_name, file) => {
      const graph = reachable(file);
      const forbidden = FORBIDDEN.filter((module) => graph.has(module)).map((module) =>
        (graph.get(module) ?? []).map((step) => relative(REPO, step)).join(' -> '),
      );
      expect(forbidden).toEqual([]);
      const dynamic = [...graph.keys()]
        .filter((module) => DYNAMIC_IMPORT.test(readFileSync(module, 'utf8')))
        .map((module) => relative(REPO, module));
      expect(dynamic).toEqual([]);
    },
  );

  it('would notice a forbidden module (the walk is not vacuous)', () => {
    // cli.ts is the one module that loads the signers: walking from it must find them.
    const graph = reachable(join(CLIENT, 'cli.ts'));
    expect(
      FORBIDDEN.filter((module) => graph.has(module))
        .map((module) => relative(REPO, module))
        .sort(),
    ).toEqual([
      'client/attestationBuilder.ts',
      'client/cli.ts',
      'client/httpSignature.ts',
      'client/keyInput.ts',
      'client/signedApi.ts',
      'client/transactionBuilder.ts',
    ]);
  });
});
