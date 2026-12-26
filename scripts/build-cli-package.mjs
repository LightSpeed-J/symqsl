// Builds the standalone CLI package (TODO-047 / TODO-031 (b)): compiles client/ and the six src/
// files it shares with the server, adds packaging/cli/{package.json,README.md} and LICENSE, pins
// every runtime dependency with an npm-shrinkwrap.json derived from the repository's own
// package-lock.json and bundles that tree into the package, checks the exact file list, and packs
// the result into dist-cli/.
//
// `--release` (used by .github/workflows/release-cli.yml) additionally refuses a dirty working tree,
// a commit that is not on origin/main, a version without its dated section and tag link in
// CHANGELOG.md (scripts/changelog.mjs), and, under GitHub Actions, a tag that does not match the
// package version. Publishing itself is a separate step (docs/technical-guide/technical-guide.md §2.4).
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { fileURLToPath } from 'node:url';
import { changelogReleaseProblems } from './changelog.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = `${root}dist-cli`;
const pkg = `${out}/package`;
const release = process.argv.includes('--release');
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const version = readJson(`${root}packaging/cli/package.json`).version;
// One version line for the project: the repository's package.json and the CLI package's must agree,
// so `symqsl --version` reports the same number from a checkout and from the installed package.
const repoVersion = readJson(`${root}package.json`).version;
if (repoVersion !== version) {
  throw new Error(`package.json version ${repoVersion} differs from packaging/cli/package.json version ${version}`);
}

if (release) {
  const status = execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' });
  if (status.trim() !== '') throw new Error('--release refuses a dirty working tree:\n' + status);
  // A release must come from main, not from a branch commit someone tagged. In CI, checkout with
  // fetch-depth 0 already holds origin/main (and a credential-less fetch of a private repository
  // would fail); locally, fetch it first. This is a guard against mistakes, not a security
  // boundary: whoever can tag a commit can also edit this script in it (technical guide §2.4).
  const mainRef = process.env.GITHUB_ACTIONS ? 'refs/remotes/origin/main' : 'FETCH_HEAD';
  if (!process.env.GITHUB_ACTIONS)
    execFileSync('git', ['fetch', '--quiet', 'origin', 'main'], { cwd: root, stdio: 'inherit' });
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', 'HEAD', mainRef], { cwd: root });
  } catch {
    throw new Error('--release: the commit being released is not on origin/main');
  }
  const changelogProblems = changelogReleaseProblems(readFileSync(`${root}CHANGELOG.md`, 'utf8'), version);
  if (changelogProblems.length > 0) throw new Error(`--release: ${changelogProblems.join('; ')}`);
  const tag = process.env.GITHUB_REF_NAME;
  if (tag !== undefined && tag !== `cli-v${version}`) {
    throw new Error(
      `--release: tag ${tag} does not match packaging/cli/package.json version ${version} (cli-v${version})`,
    );
  }
}

rmSync(out, { recursive: true, force: true });
execFileSync(process.execPath, [`${root}node_modules/typescript/bin/tsc`, '-p', `${root}client/tsconfig.build.json`], {
  stdio: 'inherit',
});
copyFileSync(`${root}packaging/cli/package.json`, `${pkg}/package.json`);
copyFileSync(`${root}packaging/cli/README.md`, `${pkg}/README.md`);
copyFileSync(`${root}LICENSE`, `${pkg}/LICENSE`);

// The CLI's direct dependency must stay in step with the version the repository is tested with.
const repoLock = readJson(`${root}package-lock.json`).packages;
const cliSdk = readJson(`${pkg}/package.json`).dependencies['symbol-sdk'];
if (repoLock['node_modules/symbol-sdk'].version !== cliSdk) {
  throw new Error(
    `packaging/cli/package.json pins symbol-sdk ${cliSdk}, but the repository tests ${repoLock['node_modules/symbol-sdk'].version}`,
  );
}

// Pin the whole runtime tree, not just symbol-sdk: npm honours a published npm-shrinkwrap.json, so
// users get exactly the transitive versions the repository's lockfile tested and audited. npm prunes
// the repository lockfile down to the CLI's tree; any version it had to change fails the build.
copyFileSync(`${root}package-lock.json`, `${pkg}/package-lock.json`);
execFileSync('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], {
  cwd: pkg,
  stdio: 'inherit',
});
renameSync(`${pkg}/package-lock.json`, `${pkg}/npm-shrinkwrap.json`);
const shrinkwrap = readJson(`${pkg}/npm-shrinkwrap.json`).packages;
for (const [path, entry] of Object.entries(shrinkwrap)) {
  if (path === '') continue;
  if (repoLock[path]?.version !== entry.version) {
    throw new Error(
      `npm-shrinkwrap.json has ${path}@${entry.version}, not the repository-tested ${repoLock[path]?.version}`,
    );
  }
  if (entry.hasInstallScript) throw new Error(`${path} has an install script; review it before shipping`);
  // Same bytes from the same place as the repository's lockfile, not just the same version number.
  if (entry.integrity !== repoLock[path].integrity)
    throw new Error(`${path}: integrity differs from package-lock.json`);
  if (!entry.resolved?.startsWith('https://registry.npmjs.org/')) {
    throw new Error(`${path}: resolved from ${entry.resolved}, not registry.npmjs.org`);
  }
}

// Bundle the pinned tree into the package (`bundleDependencies` in packaging/cli/package.json):
// installing the CLI then fetches nothing from the registry, so no later or substituted version of
// any dependency can reach the machine where private keys are typed. npm does not reliably honour a
// dependency's shrinkwrap on install, so the shrinkwrap alone is not enough.
execFileSync('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], {
  cwd: pkg,
  stdio: 'inherit',
});

// Licenses of what we redistribute (TODO-068): the bundled tree must be exactly the reviewed
// inventory, each package must still declare what the inventory recorded, and every license must be
// on the allowlist or carry a recorded exception. THIRD_PARTY_NOTICES.md then carries each package's
// license text, including those whose published package ships none.
const thirdParty = `${root}packaging/cli/third-party`;
const inventory = readJson(`${thirdParty}/inventory.json`);
const inventoried = new Map(inventory.packages.map((entry) => [entry.path, entry]));
const treeKeys = Object.keys(shrinkwrap).filter((path) => path !== '');
if (
  JSON.stringify(treeKeys.map((path) => `${path}@${shrinkwrap[path].version}`).sort()) !==
  JSON.stringify(inventory.packages.map((entry) => `${entry.path}@${entry.version}`).sort())
) {
  throw new Error(
    'the bundled tree differs from packaging/cli/third-party/inventory.json: check the licenses of the changed packages and update it',
  );
}
// Every path the inventory names is a plain path inside its package (or inside third-party/licenses):
// no `.`/`..` segments, nothing absolute, so a crafted entry cannot delete or read anything else.
const insidePath = (path, what) => {
  if (
    typeof path !== 'string' ||
    !/^[A-Za-z0-9_@-][A-Za-z0-9._@-]*(\/[A-Za-z0-9_@-][A-Za-z0-9._@-]*)*$/.test(path) ||
    path.split('/').some((segment) => segment === '.' || segment === '..')
  ) {
    throw new Error(`inventory.json: ${what} ${path} is not a plain relative path`);
  }
  return path;
};
const readInside = (base, path, what) => {
  const target = `${base}/${insidePath(path, what)}`;
  if (!existsSync(target)) throw new Error(`inventory.json: ${what} ${path} does not exist`);
  return target;
};
// Browser builds the CLI never loads are left out of the bundled copies: they embed many other
// packages (and, in symbol-sdk, another build of the unlicensed wasm crate) that would otherwise be
// redistributed too. Each removal is listed with its reason in inventory.json and in the notices.
// This runs after `npm ci` has checked every tarball against its pinned integrity.
for (const entry of inventory.packages) {
  for (const removed of entry.removed?.paths ?? []) {
    rmSync(readInside(`${pkg}/${entry.path}`, removed, `${entry.path}: removed path`), { recursive: true });
  }
}
// Packages replaced by a stand-in the project wrote (TODO-068 (6)): symbol-crypto-wasm-node declares
// no license, so it is not redistributed; symqsl's own stub (packaging/cli/stub/, under symqsl's MIT
// license) takes its place. The stub keeps the name and version, so npm treats it as the bundled
// dependency and fetches nothing; its npm-shrinkwrap.json entry loses `resolved` and `integrity`,
// which describe the upstream tarball it no longer is. Like the removals, this runs after `npm ci`
// checked the upstream tarball, and before the checks below read the stub's package.json.
const shrinkwrapFile = readJson(`${pkg}/npm-shrinkwrap.json`);
for (const entry of inventory.packages.filter((candidate) => candidate.replacedBy !== undefined)) {
  const stub = readInside(`${root}packaging/cli`, entry.replacedBy.directory, `${entry.path}: replacedBy.directory`);
  const stubManifest = readJson(`${stub}/package.json`);
  if (stubManifest.name !== entry.name || stubManifest.version !== entry.version) {
    throw new Error(`${stub}: names ${stubManifest.name}@${stubManifest.version}, not ${entry.name}@${entry.version}`);
  }
  // Bundled packages' install scripts run on the user's machine, and nothing else checks this one: only
  // plain files we expect, and a manifest with no scripts, dependencies, bin or native build.
  for (const directory of [`${root}packaging/cli/stub`, stub]) {
    if (!lstatSync(directory).isDirectory())
      throw new Error(`${directory} is not a plain directory (a symbolic link?)`);
  }
  if (stubManifest.main !== 'index.js' || stubManifest.type !== 'module') {
    throw new Error(`${stub}/package.json: main must be index.js and type module`);
  }
  const stubFiles = readdirSync(stub).sort();
  if (JSON.stringify(stubFiles) !== JSON.stringify(['index.js', 'package.json'])) {
    throw new Error(`${stub}: holds ${stubFiles.join(', ')}, not exactly index.js and package.json`);
  }
  for (const file of stubFiles) {
    if (!lstatSync(`${stub}/${file}`).isFile()) throw new Error(`${stub}/${file} is not a regular file`);
  }
  const allowedKeys = ['description', 'license', 'main', 'name', 'private', 'type', 'version'];
  const extraKeys = Object.keys(stubManifest).filter((key) => !allowedKeys.includes(key));
  if (extraKeys.length > 0) throw new Error(`${stub}/package.json: unexpected keys ${extraKeys.join(', ')}`);
  rmSync(`${pkg}/${entry.path}`, { recursive: true });
  cpSync(stub, `${pkg}/${entry.path}`, { recursive: true });
  copyFileSync(`${root}LICENSE`, `${pkg}/${entry.path}/LICENSE`);
  delete shrinkwrapFile.packages[entry.path].resolved;
  delete shrinkwrapFile.packages[entry.path].integrity;
}
writeFileSync(`${pkg}/npm-shrinkwrap.json`, JSON.stringify(shrinkwrapFile, null, 2) + '\n');
// `npm ci` leaves a record of the tree it installed. While npm takes it as current (no directory
// changed more than 10 ms after it was written), `npm pack` picks each dependency's files from that record,
// which lacks `files` lists, not from its package.json: the contents then depended on how fast the
// changes above ran (TODO-102).
rmSync(`${pkg}/node_modules/.package-lock.json`, { force: true });
const notices = [
  '# Third-party notices',
  '',
  `The symqsl CLI ${version} bundles the packages below. symqsl's own code is under the MIT license in LICENSE;`,
  'each bundled package is under its own license, reproduced here where one is available. Where noted, files the',
  'CLI never loads were left out of the bundled copy, which therefore differs from the package published on npm.',
];
const listed = new Map();
for (const path of treeKeys.sort()) {
  const entry = inventoried.get(path);
  const manifest = readJson(`${pkg}/${path}/package.json`);
  if (manifest.name !== entry.name) {
    throw new Error(`${path}: package.json names ${manifest.name}, inventory.json records ${entry.name}`);
  }
  const declared = manifest.license ?? null;
  if (declared !== entry.declared) {
    throw new Error(`${path}: package.json declares license ${declared}, inventory.json records ${entry.declared}`);
  }
  const hasException = typeof entry.exception === 'string' && entry.exception !== '';
  if ((!inventory.allowedLicenses.includes(entry.license) || entry.declared !== entry.license) && !hasException) {
    throw new Error(
      `${path}: license ${entry.license} (declared ${entry.declared}) needs an exception in inventory.json`,
    );
  }
  let text;
  let source;
  if (entry.notice?.file !== undefined) {
    text = readFileSync(readInside(`${pkg}/${path}`, entry.notice.file, `${path}: notice.file`), 'utf8');
    source = `${entry.notice.file} in the package`;
  } else if (entry.notice?.text !== undefined) {
    text = readFileSync(readInside(`${thirdParty}/licenses`, entry.notice.text, `${path}: notice.text`), 'utf8');
    source = entry.notice.source;
    if (typeof source !== 'string' || source === '') throw new Error(`${path}: notice.text needs a notice.source`);
    // Text taken from the package's own README must still be found there word for word.
    if (entry.notice.verbatimIn !== undefined) {
      const readme = readInside(`${pkg}/${path}`, entry.notice.verbatimIn, `${path}: notice.verbatimIn`);
      if (!readFileSync(readme, 'utf8').includes(text.trim())) {
        throw new Error(`${path}: ${entry.notice.text} is not found verbatim in its ${entry.notice.verbatimIn}`);
      }
    }
  } else if (!hasException) {
    // A license text left out silently would break the very notice requirement this file is for.
    throw new Error(`${path}: inventory.json gives no notice and no exception`);
  }
  if (text?.includes('```')) throw new Error(`${path}: its license text contains a code fence`);
  // Code from elsewhere inside a package, under its own terms (reviewed by hand, TODO-068 (4)).
  for (const embedded of entry.embedded ?? []) readInside(`${pkg}/${path}`, embedded.file, `${path}: embedded.file`);
  // The same name and version can sit at two paths of the tree; its notice is listed once.
  const heading = `## ${entry.name} ${entry.version}`;
  const facts = JSON.stringify({ ...entry, path: undefined });
  const first = listed.get(heading);
  if (first !== undefined) {
    // Listed once, so a second copy must not carry notes the first one lacks.
    if (facts !== first) throw new Error(`${path}: differs from the other ${entry.name} ${entry.version} entry`);
    continue;
  }
  listed.set(heading, facts);
  notices.push('', heading, '', `- License: ${entry.license ?? 'none declared'}`);
  if (entry.declared !== entry.license) notices.push(`- Declared by the package: ${entry.declared ?? 'nothing'}`);
  if (hasException) notices.push(`- Note: ${entry.exception}`);
  if (entry.replacedBy !== undefined) {
    notices.push(
      `- Replaced: the bundled copy is symqsl's own stand-in (packaging/cli/${entry.replacedBy.directory}), not the published package; ${entry.replacedBy.reason}`,
    );
  }
  if (entry.removed !== undefined) {
    notices.push(`- Left out of the bundled copy: ${entry.removed.paths.join(', ')} (${entry.removed.reason})`);
  }
  for (const embedded of entry.embedded ?? []) notices.push(`- Contains ${embedded.file}: ${embedded.note}`);
  if (text === undefined) {
    notices.push('', 'No license text is available.');
  } else {
    notices.push(`- Text from: ${source}`, '', '```text', text.trimEnd(), '```');
  }
}
writeFileSync(`${pkg}/THIRD_PARTY_NOTICES.md`, notices.join('\n') + '\n');

// Exactly these files may ship: no stray scratch files, test helpers or newly imported server code.
const EXPECTED_FILES = [
  'LICENSE',
  'README.md',
  'THIRD_PARTY_NOTICES.md',
  'client/adif.js',
  'client/agentShell.js',
  'client/apiClient.js',
  'client/approvalNotice.js',
  'client/attestationBuilder.js',
  'client/attestationCheck.js',
  'client/attestationJudgment.js',
  'client/attestationVerify.js',
  'client/calendar.js',
  'client/callsignResolution.js',
  'client/cardVerification.js',
  'client/chainStatus.js',
  'client/cli.js',
  'client/cliArgs.js',
  'client/commands/common.js',
  'client/commands/get.js',
  'client/commands/lookup.js',
  'client/commands/outbox.js',
  'client/commands/pending.js',
  'client/consent.js',
  'client/displaySafe.js',
  'client/ed25519Backend.js',
  'client/facade.js',
  'client/httpSignature.js',
  'client/keyInput.js',
  'client/knownCallsigns.js',
  'client/logAggregate.js',
  'client/logJudgment.js',
  'client/logNormalize.js',
  'client/outbox.js',
  'client/ownerOnlyFile.js',
  'client/pollUntil.js',
  'client/qslCard.js',
  'client/signatureCheck.js',
  'client/signedApi.js',
  'client/signingAccount.js',
  'client/spendingLimits.js',
  'client/submissionFile.js',
  'client/transactionBuilder.js',
  'client/trustedAttestors.js',
  'npm-shrinkwrap.json',
  'package.json',
  'src/directory/attestation.js',
  'src/directory/callsign.js',
  'src/http/contentDigest.js',
  'src/http/signatureBase.js',
  'src/log/adifValues.js',
  'src/log/message.js',
  'src/qsl/message.js',
  'src/qsl/types.js',
];
const [dryRun] = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json'], { cwd: pkg, encoding: 'utf8' }));
const actual = dryRun.files
  .map((file) => file.path)
  .filter((path) => !path.startsWith('node_modules/'))
  .sort();
if (JSON.stringify(actual) !== JSON.stringify(EXPECTED_FILES)) {
  throw new Error(
    `unexpected package contents:\n  expected ${EXPECTED_FILES.join(', ')}\n  actual   ${actual.join(', ')}`,
  );
}

// Every bundled package is one the shrinkwrap pinned, and every pinned package is bundled.
const pinned = Object.keys(shrinkwrap)
  .filter((path) => path !== '')
  .map((path) => path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length))
  .sort();
const bundled = [...dryRun.bundled].sort();
if (JSON.stringify([...new Set(pinned)]) !== JSON.stringify([...new Set(bundled)])) {
  throw new Error(
    `bundled dependencies differ from the pinned tree:\n  pinned  ${pinned.join(', ')}\n  bundled ${bundled.join(', ')}`,
  );
}

execFileSync('npm', ['pack', '--pack-destination', out], { cwd: pkg, stdio: 'inherit' });
