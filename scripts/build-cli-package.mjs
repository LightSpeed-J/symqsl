// Builds the standalone CLI package (TODO-047 / TODO-031 (b)): compiles client/ and the four src/
// files it shares with the server, adds packaging/cli/{package.json,README.md} and LICENSE, and
// packs the result into dist-cli/. Publishing the tarball is a separate, manual maintainer step
// (docs/technical-guide/technical-guide.md).
import { execFileSync } from 'node:child_process';
import { copyFileSync, readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = `${root}dist-cli`;
const pkg = `${out}/package`;

rmSync(out, { recursive: true, force: true });
execFileSync(process.execPath, [`${root}node_modules/typescript/bin/tsc`, '-p', `${root}client/tsconfig.build.json`], {
  stdio: 'inherit',
});
copyFileSync(`${root}packaging/cli/package.json`, `${pkg}/package.json`);
copyFileSync(`${root}packaging/cli/README.md`, `${pkg}/README.md`);
copyFileSync(`${root}LICENSE`, `${pkg}/LICENSE`);

// The CLI's one runtime dependency must stay in step with the version the repository is tested with.
const rootSdk = JSON.parse(readFileSync(`${root}node_modules/symbol-sdk/package.json`, 'utf8')).version;
const cliSdk = JSON.parse(readFileSync(`${pkg}/package.json`, 'utf8')).dependencies['symbol-sdk'];
if (rootSdk !== cliSdk) {
  throw new Error(`packaging/cli/package.json pins symbol-sdk ${cliSdk}, but the repository tests ${rootSdk}`);
}

execFileSync('npm', ['pack', '--pack-destination', out], { cwd: pkg, stdio: 'inherit' });
