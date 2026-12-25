import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { gzipSync } from 'node:zlib';
import { bundledPackageOf, comparePackages, readPackage, tarFiles } from './packageCompare.mjs';

/** One tar entry, as npm writes it unless `over` says otherwise. */
function entry(path, content = '', over = {}) {
  const body = Buffer.from(content);
  const header = Buffer.alloc(512);
  header.write(path, 0);
  header.write(over.mode ?? '000644 ', 100);
  header.write(body.length.toString(8).padStart(11, '0'), 124);
  header.write(over.type ?? '0', 156);
  header.write('ustar\0' + '00', 257);
  header.write(over.prefix ?? '', 345);
  header.fill(' ', 148, 156);
  header.write(
    header
      .reduce((a, b) => a + b, 0)
      .toString(8)
      .padStart(6, '0') + '\0',
    148,
  );
  return Buffer.concat([header, body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
}
const pax = (key, value) => {
  const rest = ` ${key}=${value}\n`;
  let length = rest.length;
  while (`${length}${rest}`.length !== length) length = `${length}${rest}`.length;
  return entry('PaxHeader/x', `${length}${rest}`, { type: 'x' });
};
const tar = (...entries) => Buffer.concat([...entries, Buffer.alloc(1024)]);
const files = (contents) =>
  tarFiles(tar(...Object.entries(contents).map(([path, text]) => entry(`package/${path}`, text))));

describe('tarFiles', () => {
  it('reads files, a prefixed path and a pax path', () => {
    const long = `package/${'d/'.repeat(80)}f.js`;
    const read = tarFiles(
      tar(
        entry('package/a.js', 'A', { mode: '000755 ' }),
        entry('b.js', 'B', { prefix: 'package/x' }),
        pax('path', long),
        entry('cut', 'C'),
      ),
    );
    expect([...read].map(([path, { content, mode }]) => [path, content.toString(), mode])).toEqual([
      ['a.js', 'A', 0o755],
      ['x/b.js', 'B', 0o644],
      [long.slice('package/'.length), 'C', 0o644],
    ]);
  });

  it('refuses what npm pack never writes', () => {
    const refuses = (bytes, message) => expect(() => tarFiles(bytes)).toThrow(message);
    refuses(tar(entry('package/a'), entry('package/a')), 'twice');
    refuses(tar(entry('package/a', '', { type: '2' })), 'entry type');
    refuses(tar(entry('package/../a')), 'unexpected path');
    refuses(tar(entry('other/a')), 'unexpected path');
    refuses(tar(pax('linkpath', 'x'), entry('package/a')), 'pax key');
    refuses(tar(pax('mode', '755'), entry('package/a')), 'pax key');
    refuses(tar(entry('package/a//b')), 'unexpected path');
    refuses(tar(entry('package/a', 'A'.repeat(600))).subarray(0, 1024), 'truncated');
    refuses(tar(pax('size', '9'), entry('package/a', 'A')), 'sizes');
    refuses(tar(pax('path', 'package/a'), pax('path', 'package/b'), entry('package/c')), 'two pax');
    refuses(Buffer.concat([tar(entry('package/a')), entry('package/b')]), 'after the end');
    refuses(entry('package/a'), 'truncated');
    const damaged = tar(entry('package/a'));
    damaged[0] ^= 1;
    refuses(damaged, 'checksum');
  });
});

describe('readPackage', () => {
  it('hashes the uncompressed bytes: the compression level does not matter', () => {
    const bytes = tar(entry('package/a', 'A'.repeat(5000)));
    const [fast, best] = [1, 9].map((level) => gzipSync(bytes, { level }));
    expect(fast.equals(best)).toBe(false);
    expect(readPackage(fast).sha256).toBe(readPackage(best).sha256);
  });
});

describe('readPackage on what is not one plain gzip member', () => {
  const good = gzipSync(tar(entry('package/a', 'A')));
  it('refuses more members, trailing data, damage and a decompression bomb', () => {
    expect(() => readPackage(Buffer.concat([good, gzipSync('')]))).toThrow('after the end');
    expect(() => readPackage(Buffer.concat([good, Buffer.from([0, 1])]))).toThrow('after the end');
    const damaged = Buffer.from(good);
    damaged[damaged.length - 5] ^= 1;
    expect(() => readPackage(damaged)).toThrow('damaged');
    expect(() => readPackage(tar())).toThrow('not a plain gzip');
    expect(() => readPackage(gzipSync(Buffer.alloc(201 * 1024 * 1024), { level: 1 }))).toThrow(/larger than/);
  });
});

describe('npm run release:compare', () => {
  it('exits 0 only for the same contents, 1 for a difference to look at, 2 when it cannot compare', () => {
    const dir = mkdtempSync(join(tmpdir(), 'symqsl-compare-test-'));
    const at = (name) => join(dir, name);
    const save = (name, bytes, level) => writeFileSync(at(name), gzipSync(bytes, { level }));
    const script = fileURLToPath(new URL('compare-cli-package.mjs', import.meta.url));
    const run = (...args) => {
      const { status, stdout, stderr } = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
      return { status, text: stdout + stderr };
    };
    try {
      const version = (v) => entry('package/package.json', `{"version":"${v}"}`);
      const dep = entry('package/node_modules/dep/index.js', 'x');
      save('a.tgz', tar(version('0.1.0'), dep), 1);
      save('same.tgz', tar(version('0.1.0'), dep), 9);
      save('next.tgz', tar(version('0.2.0'), dep), 9);
      save('reordered.tgz', tar(dep, version('0.1.0')), 9);
      save('dep.tgz', tar(version('0.1.0')), 9);
      save('bad.tgz', tar(entry('package/\u001b[2J/../a')), 9);
      expect(run('--identical', at('a.tgz'), at('same.tgz'))).toMatchObject({ status: 0 });
      expect(run('--identical', at('a.tgz'), at('next.tgz'))).toMatchObject({ status: 1 });
      expect(run(at('a.tgz'), at('next.tgz'))).toMatchObject({ status: 0 });
      expect(run(at('a.tgz'), at('dep.tgz'))).toMatchObject({ status: 1 });
      const metadata = run(at('a.tgz'), at('reordered.tgz'));
      expect(metadata).toMatchObject({ status: 1 });
      expect(metadata.text).toContain("archives' metadata");
      // Comparing the local build with itself would always pass.
      expect(run('--identical', at('a.tgz'), at('a.tgz'))).toMatchObject({ status: 2 });
      expect(run('--identical')).toMatchObject({ status: 2 });
      expect(run(at('a.tgz'), at('missing.tgz'))).toMatchObject({ status: 2 });
      const hostile = run('--identical', at('bad.tgz'), at('a.tgz'));
      expect(hostile).toMatchObject({ status: 2 });
      expect(hostile.text).not.toContain('\u001b');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('comparePackages', () => {
  const base = {
    'package.json': '{"version":"0.1.0"}',
    'client/cli.js': 'one',
    'node_modules/dep/package.json': '{"version":"1.2.3"}',
    'node_modules/dep/index.js': 'x',
  };

  it('finds nothing between equal packages', () => {
    expect(comparePackages(files(base), files(base))).toMatchObject({ own: [], bundled: [] });
  });

  it('tells a version bump from other changes, and own files from dependencies', () => {
    const next = { ...base, 'package.json': '{"version":"0.2.0"}', 'client/cli.js': 'two', 'src/new.js': '' };
    expect(comparePackages(files(base), files(next))).toEqual({
      from: '0.1.0',
      to: '0.2.0',
      own: [
        { path: 'client/cli.js', change: 'changed' },
        { path: 'package.json', change: 'version only' },
        { path: 'src/new.js', change: 'added' },
      ],
      bundled: [],
    });
    const scripts = { ...base, 'package.json': '{"version":"0.2.0","scripts":{"install":"x"}}' };
    expect(comparePackages(files(base), files(scripts)).own).toEqual([{ path: 'package.json', change: 'changed' }]);
  });

  it('reports a dependency that differs, even at the same version', () => {
    const extra = { ...base, 'node_modules/dep/CHANGELOG.md': 'c' };
    expect(comparePackages(files(base), files(extra)).bundled).toEqual([
      {
        path: 'node_modules/dep',
        from: '1.2.3',
        to: '1.2.3',
        files: [{ path: 'CHANGELOG.md', change: 'added' }],
      },
    ]);
  });

  it('reports a removed file, a changed mode and a dependency update', () => {
    const next = files({ ...base, 'node_modules/dep/package.json': '{"version":"1.3.0"}' });
    next.delete('client/cli.js');
    next.set('package.json', { ...next.get('package.json'), mode: 0o755 });
    expect(comparePackages(files(base), next)).toMatchObject({
      own: [
        { path: 'client/cli.js', change: 'removed' },
        { path: 'package.json', change: 'mode changed' },
      ],
      bundled: [{ path: 'node_modules/dep', from: '1.2.3', to: '1.3.0' }],
    });
  });

  it('does not call a dependency that moves with the version "version only"', () => {
    const manifest = (version, dep) => ({ 'package.json': JSON.stringify({ version, dependencies: { dep } }) });
    const own = (a, b) => comparePackages(files(a), files(b)).own;
    expect(own(manifest('0.1.0', '0.1.0'), manifest('0.2.0', '0.2.0'))).toEqual([
      { path: 'package.json', change: 'changed' },
    ]);
    const lock = (version) => ({
      'package.json': JSON.stringify({ version }),
      'npm-shrinkwrap.json': JSON.stringify({ version, packages: { '': { version } } }),
      'THIRD_PARTY_NOTICES.md': `The symqsl CLI ${version} bundles the packages below.`,
    });
    expect(own(lock('0.1.0'), lock('0.2.0')).map(({ change }) => change)).toEqual(Array(3).fill('version only'));
  });

  it('names nested and scoped dependencies', () => {
    expect(bundledPackageOf('node_modules/a/node_modules/@b/c/lib/x.js')).toBe('node_modules/a/node_modules/@b/c');
    expect(bundledPackageOf('client/cli.js')).toBeUndefined();
  });
});
