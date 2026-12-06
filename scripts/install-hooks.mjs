// `npm run hooks:install` (TODO-082): installs a pre-commit hook that runs the version and history
// check on what is about to be committed. Opt-in, once per clone, and only from a checkout you trust.
//
// The hook and the check scripts it runs are COPIED into .git/, which no branch can change: a hook
// directory tracked in the repository (core.hooksPath) would let any branch or pull request add a
// hook that git runs as soon as you check it out, and a hook that ran the working tree's scripts would
// run a pull request's code on every commit made on its branch. Re-run this on main after the check
// scripts change.
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
// The common directory: git runs its hooks from there in every linked worktree too.
const gitDir = resolve(root, git('rev-parse', '--git-common-dir'));
let hooksPath = '';
try {
  hooksPath = git('config', '--get', 'core.hooksPath');
} catch {
  // unset: git uses .git/hooks
}
if (hooksPath !== '') {
  console.error(
    `core.hooksPath is set (${hooksPath}), so git would not run .git/hooks: unset it first (git config --unset core.hooksPath)`,
  );
  process.exit(1);
}

const MARK = '# symqsl version and history check (scripts/install-hooks.mjs)';
const copies = join(gitDir, 'symqsl-hooks');
const hook = join(gitDir, 'hooks', 'pre-commit');

const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
if (branch !== 'main') console.warn(`warning: installing from branch ${branch}; install from main, which you trust`);
if (existsSync(hook) && !readFileSync(hook, 'utf8').includes(MARK)) {
  console.error(`${hook} exists and is not this project's hook: leaving it alone`);
  process.exit(1);
}
mkdirSync(copies, { recursive: true });
for (const file of ['check-versioning.mjs', 'versioning.mjs'])
  copyFileSync(join(root, 'scripts', file), join(copies, file));
mkdirSync(join(gitDir, 'hooks'), { recursive: true });
const quote = (text) => `'${text.replaceAll("'", "'\\''")}'`;
// Compares with what is pushed (the upstream), so amending an unpushed commit is not refused; HEAD
// when there is no upstream. Uses the node that installed it; if that is gone (a node upgrade), the
// one on PATH, and says to re-run the install.
writeFileSync(
  hook,
  [
    '#!/bin/sh',
    MARK,
    "# Runs copies kept in .git/symqsl-hooks, not the working tree's scripts.",
    `NODE=${quote(process.execPath)}`,
    'if [ ! -x "$NODE" ]; then',
    '  echo "symqsl pre-commit: $NODE is gone; re-run npm run hooks:install" >&2',
    '  NODE=$(command -v node) || exit 1',
    'fi',
    'DIR="$(git rev-parse --git-common-dir)/symqsl-hooks"',
    '# Only a warning: the copies stay what runs (a branch must not be able to change that).',
    'for f in check-versioning.mjs versioning.mjs; do',
    '  git show "HEAD:scripts/$f" 2>/dev/null | cmp -s - "$DIR/$f" ||',
    '    echo "symqsl pre-commit: the hook\'s copy of $f differs from HEAD; on main, re-run npm run hooks:install" >&2',
    'done',
    "BASE=$(git rev-parse -q --verify '@{upstream}' 2>/dev/null || git rev-parse HEAD)",
    'exec "$NODE" "$DIR/check-versioning.mjs" --staged --base "$BASE"',
    '',
  ].join('\n'),
);
chmodSync(hook, 0o755);
console.log(`installed ${hook} (check scripts copied to ${copies})`);
