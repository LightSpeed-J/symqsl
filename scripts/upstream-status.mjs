// `npm run upstream:status`: the upstream facts the waiting TODOs are re-checked against, in one
// table (only states, dates, counts, versions and printable-ASCII label names: never issue or comment
// text, which is third-party).
// Needs `gh` (signed in) and network access. Add a line here when a TODO starts waiting on upstream.
import { execFileSync } from 'node:child_process';

const ISSUES = [
  ['TODO-007', 'symbol/symbol', 2188, 'license of symbol-crypto-wasm-node (issue)'],
  ['TODO-007', 'symbol/symbol', 2274, 'LICENSE for sdk/javascript (our PR)'],
  ['TODO-014', 'typescript-eslint/typescript-eslint', 10940, 'TypeScript 7 support'],
];
const PACKAGES = [
  ['TODO-007', 'symbol-crypto-wasm-node', []],
  ['TODO-080', 'symbol-sdk', []],
  ['TODO-014', 'typescript-eslint', ['peerDependencies.typescript']],
  ['TODO-014', 'typescript', []],
];

const run = (command, args) => {
  try {
    return execFileSync(command, args, { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return undefined;
  }
};

for (const [todo, repo, number, what] of ISSUES) {
  const json = run('gh', ['api', `repos/${repo}/issues/${number}`]);
  if (json === undefined) {
    console.log(`${todo}  ${repo}#${number}  (could not read)  ${what}`);
    continue;
  }
  const issue = JSON.parse(json);
  const kind = issue.pull_request === undefined ? 'issue' : issue.pull_request.merged_at ? 'PR merged' : 'PR';
  const labels = issue.labels
    .map((label) => (/^[\x20-\x7E]{1,50}$/.test(label.name) ? label.name : '(non-ASCII label)'))
    .join(',');
  console.log(
    `${todo}  ${repo}#${number}  ${kind} ${issue.state}, ${issue.comments} comments, updated ${issue.updated_at.slice(0, 10)}${labels ? `, labels ${labels}` : ''}  ${what}`,
  );
}
for (const [todo, name, fields] of PACKAGES) {
  const json = run('npm', ['view', name, 'version', 'time.modified', ...fields, '--json']);
  if (json === undefined) {
    console.log(`${todo}  npm ${name}  (could not read)`);
    continue;
  }
  const info = JSON.parse(json);
  const extra = fields.map((field) => `${field} ${JSON.stringify(info[field])}`).join(', ');
  console.log(
    `${todo}  npm ${name}  ${info.version}, modified ${String(info['time.modified']).slice(0, 10)}${extra ? `, ${extra}` : ''}`,
  );
}
