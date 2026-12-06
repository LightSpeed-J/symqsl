// Checks how the project records versions and history (TODO-082): versioned documents and their
// English translations, todo/, and the package versions. With --base <ref>, also checks the
// changes since that commit: a changed document needs a new version, and committed history rows
// (and archived todo rows) are never rewritten.
//
//   node scripts/check-versioning.mjs                    the working tree
//   node scripts/check-versioning.mjs --base HEAD --staged   what is about to be committed (the pre-commit
//                                                        hook from `npm run hooks:install` runs a copy of this)
//   node scripts/check-versioning.mjs --base <sha>       CI: everything since <sha>
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import {
  archiveChangeProblems,
  documentChangeProblems,
  documentProblems,
  isVersionedDocument,
  localDate,
  packageProblems,
  todoProblems,
  translationChangeProblems,
  translationProblems,
} from './versioning.mjs';

// The repository being checked: the current one, so a copy of this script in .git/ works too.
const root = `${execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()}/`;
const args = process.argv.slice(2);
const staged = args.includes('--staged');
const baseIndex = args.indexOf('--base');
const base = baseIndex === -1 ? undefined : args[baseIndex + 1];
if (baseIndex !== -1 && (base === undefined || !/^[\w.~^][\w./~^-]*$/.test(base))) {
  console.error('check-versioning: --base needs a commit');
  process.exit(2);
}

const git = (...gitArgs) => execFileSync('git', gitArgs, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const show = (spec) => {
  try {
    return execFileSync('git', ['show', spec], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    return undefined;
  }
};
// The text as it will be committed (--staged) or as it is in the working tree.
// A tracked symlink is not followed (its target could be outside the repository).
const read = (path) => {
  if (staged) return show(`:${path}`);
  try {
    return lstatSync(`${root}${path}`).isSymbolicLink() ? undefined : readFileSync(`${root}${path}`, 'utf8');
  } catch {
    return undefined; // deleted in the working tree
  }
};
// A renamed file is compared with its old path's base text, so a rename cannot hide a rewritten history.
const renamed = new Map();
if (base !== undefined) {
  const fields = git('diff', ...(staged ? ['--cached'] : []), '-M', '--name-status', '-z', base).split('\0');
  for (let i = 0; i < fields.length;) {
    const status = fields[i++];
    if (status.startsWith('R') || status.startsWith('C')) {
      const [from, to] = [fields[i++], fields[i++]];
      if (status.startsWith('R')) renamed.set(to, from);
    } else if (status !== '') i++;
  }
}
const readBase = (path) => (base === undefined ? undefined : show(`${base}:${renamed.get(path) ?? path}`));

if (base !== undefined && show(`${base}:package.json`) === undefined) {
  console.error(`check-versioning: cannot read commit ${base}`);
  process.exit(2);
}

const files = git('ls-files', '-z', '--cached')
  .split('\0')
  .filter((path) => path !== '');
const today = localDate(new Date()); // the project dates everything in local time
const problems = [];

for (const path of files.filter((p) => p.startsWith('docs/') && p.endsWith('.md'))) {
  const text = read(path);
  if (text === undefined) continue; // removed from the index
  if (path.endsWith('.en.md')) {
    const original = read(path.replace(/\.en\.md$/, '.md'));
    if (original === undefined) continue;
    problems.push(...translationProblems(path, text, original, today));
    problems.push(...translationChangeProblems(path, readBase(path), text));
  } else {
    const baseText = readBase(path);
    if (isVersionedDocument(text)) problems.push(...documentProblems(path, text, today));
    if (isVersionedDocument(text) || isVersionedDocument(baseText ?? ''))
      problems.push(...documentChangeProblems(path, baseText, text));
  }
}

const archives = {};
for (const path of files.filter((p) => /^todo\/archive\/\d{4}-\d{2}\.md$/.test(p))) {
  const text = read(path);
  if (text === undefined) continue;
  archives[path.slice('todo/archive/'.length)] = text;
  problems.push(...archiveChangeProblems(path, readBase(path), text));
}
problems.push(...todoProblems(read('todo/TODO.md') ?? '', archives, today));

const json = (path) => JSON.parse(read(path) ?? '{}');
problems.push(...packageProblems(json('package.json'), json('package-lock.json'), json('packaging/cli/package.json')));

if (problems.length > 0) {
  // Problems quote text from the files (a checked-out branch's): no control characters reach the terminal.
  const safe = (text) =>
    [...text]
      .map((c) => {
        const code = c.charCodeAt(0);
        return code < 0x20 || (code >= 0x7f && code <= 0x9f) ? `\\u${code.toString(16).padStart(4, '0')}` : c;
      })
      .join('');
  console.error(`check-versioning: ${problems.length} problem(s)\n` + problems.map((p) => `  - ${safe(p)}`).join('\n'));
  console.error('See CLAUDE.md ("Versions and history") and `npm run doc:bump`.');
  process.exit(1);
}
console.log(`check-versioning: ok${base === undefined ? '' : ` (changes since ${base})`}${staged ? ' (staged)' : ''}`);
