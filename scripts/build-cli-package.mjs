// Builds the standalone CLI package (TODO-047 / TODO-031 (b)): compiles client/ and the six src/
// files it shares with the server, adds packaging/cli/{package.json,README.md} and LICENSE, pins
// every runtime dependency with an npm-shrinkwrap.json derived from the repository's own
// package-lock.json and bundles that tree into the package, checks the exact file list, and packs
// the result into dist-cli/.
//
// `--release` (used by .github/workflows/release-cli.yml) additionally refuses a dirty working tree,
// a commit that is not on origin/main, and, under GitHub Actions, a tag that does not match the
// package version. Publishing itself is a separate step (docs/technical-guide/technical-guide.md §2.4).
import { execFileSync } from 'node:child_process';
import { copyFileSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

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

// Exactly these files may ship: no stray scratch files, test helpers or newly imported server code.
const EXPECTED_FILES = [
  'LICENSE',
  'README.md',
  'client/adif.js',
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
  'client/commands/common.js',
  'client/commands/get.js',
  'client/commands/lookup.js',
  'client/commands/outbox.js',
  'client/commands/pending.js',
  'client/consent.js',
  'client/displaySafe.js',
  'client/facade.js',
  'client/httpSignature.js',
  'client/keyInput.js',
  'client/knownCallsigns.js',
  'client/outbox.js',
  'client/ownerOnlyFile.js',
  'client/pollUntil.js',
  'client/qslCard.js',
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
