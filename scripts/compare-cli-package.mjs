// `npm run release:compare -- [--identical] [<before> [<after>]]`: compares two builds of the
// standalone CLI package (technical guide §2.4, TODO-102). Each is a `.tgz` path or a version
// published on npm; default: npm's latest version and the package `npm run build:cli` just made.
//
//   (default)     what a release changes: symqsl's own files, and any difference in a bundled
//                 dependency. Exit 1 if a dependency (or only the archives' metadata) differs, so
//                 that it is looked at.
//   --identical   for the tarball staged on npm: exit 0 only if both unpack to exactly the same
//                 bytes, i.e. the release workflow built what this machine builds from the tag.
//
// Exit 2 when the comparison could not be made. Reads the tarballs in memory (packageCompare.mjs) and runs nothing from them.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { comparePackages, readPackage } from './packageCompare.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const printable = (text) => text.replace(/[^\x20-\x7e]/g, '?');
/** File names come from the tarballs: printed quoted, so none can fake a line of this report. */
const shown = (text) => printable(JSON.stringify(text ?? null));
const isVersion = (spec) => spec === 'latest' || VERSION.test(spec);

function published(version) {
  const dir = mkdtempSync(join(tmpdir(), 'symqsl-compare-'));
  try {
    // npm checks the download against the registry's integrity value.
    execFileSync('npm', ['pack', `symqsl@${version}`, '--ignore-scripts', '--silent', '--pack-destination', dir], {
      cwd: dir,
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    const [name] = readdirSync(dir).filter((file) => file.endsWith('.tgz'));
    if (name === undefined) throw new Error(`npm pack gave no tarball for symqsl@${version}`);
    return readFileSync(join(dir, name));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function load(spec) {
  return readPackage(isVersion(spec) ? published(spec) : readFileSync(spec));
}

function main(args) {
  const identical = args.includes('--identical');
  const specs = args.filter((arg) => arg !== '--identical');
  if (specs.length > 2 || specs.some((spec) => spec.startsWith('-'))) {
    throw new Error('usage: npm run release:compare -- [--identical] [<version or .tgz> [<version or .tgz>]]');
  }
  if (identical && specs.length === 0) throw new Error('--identical needs the tarball to check');
  const { version } = JSON.parse(readFileSync(`${root}packaging/cli/package.json`, 'utf8'));
  const [beforeSpec = 'latest', afterSpec = `${root}dist-cli/symqsl-${version}.tgz`] = specs;
  const [source, target] = [beforeSpec, afterSpec].map((spec) => (isVersion(spec) ? spec : realpathSync(spec)));
  if (source === target) throw new Error('both are the same package: nothing to compare');
  console.log(`before: ${shown(source)}\nafter:  ${shown(target)}`);
  const [before, after] = [load(beforeSpec), load(afterSpec)];

  const { from, to, own, bundled } = comparePackages(before.files, after.files);
  console.log(`before: symqsl ${shown(from)}, ${before.files.size} files, unpacked SHA-256 ${before.sha256}`);
  console.log(`after:  symqsl ${shown(to)}, ${after.files.size} files, unpacked SHA-256 ${after.sha256}`);
  const same = before.sha256 === after.sha256;
  if (same) {
    console.log('IDENTICAL: both unpack to exactly the same bytes.');
    return true;
  }
  console.log(`symqsl's own files: ${own.length === 0 ? 'no difference' : ''}`);
  for (const { path, change } of own) console.log(`  ${change}: ${shown(path)}`);
  console.log(`bundled dependencies: ${bundled.length === 0 ? 'no difference' : ''}`);
  for (const { path, from: was, to: is, files } of bundled) {
    console.log(`  ${shown(path)}: ${was === is ? `same version ${shown(is)}` : `${shown(was)} -> ${shown(is)}`}`);
    for (const file of files) console.log(`    ${file.change}: ${shown(file.path)}`);
  }
  if (identical) {
    console.log('NOT IDENTICAL: do not approve this version until the difference is explained.');
    return false;
  }
  if (own.length === 0 && bundled.length === 0) {
    console.log("CHECK: the files are the same, but the archives' metadata (such as timestamps) differs.");
    return false;
  }
  if (bundled.length > 0) console.log('CHECK: a bundled dependency differs; make sure each difference is intended.');
  return bundled.length === 0;
}

try {
  if (!main(process.argv.slice(2))) process.exitCode = 1;
} catch (error) {
  console.error(`release:compare: ${printable(error instanceof Error ? error.message : String(error))}`);
  process.exitCode = 2;
}
