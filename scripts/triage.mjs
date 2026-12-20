// `npm run triage:export [-- <n>…]` and `npm run triage:check -- <dir> <n>…`: the export and the
// check before acting of docs/project-management/issue-triage.md §3–§4 (TODO-098).
//
//   export [<n>…]       export the given issues (default: every open one) into a new directory
//                       outside the repository, made with mkdtemp, plus the issue index, the pull
//                       requests (numbers and states only), the labels, the tracked files and HEAD
//   check <dir> <n>…    for each issue, OK only if it is an exported issue (not a pull request)
//                       whose updatedAt and content (SHA-256 of the exported fields, fetched
//                       again; never printed) have not changed since the export
//
// Prints only the directory, numbers, counts and OK/NG lines: never an issue's text. `gh` and `git`
// run with argument arrays (no shell), their output goes straight into the files, and their error
// output is discarded. Needs `gh` (signed in). Acting on an issue (reply, label, close) is not done
// here: the maintainer approves each one and the main agent runs it (issue-triage.md §5).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LIST_LIMIT,
  TriageError,
  checkBeforeActing,
  exportTargets,
  inside,
  numbersOf,
  parseIssueNumber,
} from './triageCore.mjs';

const REPO = 'LightSpeed-J/symqsl';
const ISSUE_FIELDS =
  'number,title,author,state,stateReason,closed,closedAt,labels,createdAt,updatedAt,url,body,comments';
const PREFIX = 'symqsl-triage-';
const root = realpathSync(fileURLToPath(new URL('..', import.meta.url)));

const run = (command, args) =>
  execFileSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 60_000,
    stdio: ['ignore', 'pipe', 'ignore'],
  });

function numbersFrom(args) {
  return args.map((arg) => {
    const number = parseIssueNumber(arg);
    if (number === undefined) throw new TriageError(`not a decimal issue number: ${JSON.stringify(arg.slice(0, 20))}`);
    return number;
  });
}

/** The export directory given to `check`: one `export` made (under the temp directory, outside the repository). */
function exportDir(arg) {
  if (arg === undefined) throw new TriageError('check needs the export directory');
  const temp = realpathSync(tmpdir());
  let dir;
  try {
    dir = realpathSync(arg);
  } catch {
    throw new TriageError('the export directory does not exist');
  }
  const stat = statSync(dir);
  const ownOnly = stat.isDirectory() && stat.uid === process.getuid?.() && (stat.mode & 0o777) === 0o700;
  if (!inside(dir, temp) || dir === temp || inside(dir, root) || !basename(dir).startsWith(PREFIX) || !ownOnly) {
    throw new TriageError(
      'the export directory must be one triage:export made (under the temp directory, outside the repository, yours only)',
    );
  }
  for (const name of ['index.json', 'pulls.json']) {
    if (!existsSync(join(dir, name))) throw new TriageError(`the export directory has no ${name}`);
  }
  return dir;
}

function exportIssues(requested) {
  const temp = realpathSync(tmpdir());
  if (inside(temp, root)) throw new TriageError('the temp directory is inside the repository');
  const indexText = run('gh', [
    'issue',
    'list',
    '-R',
    REPO,
    '--state',
    'all',
    '--limit',
    String(LIST_LIMIT),
    '--json',
    'number,title,state,stateReason,labels,updatedAt',
  ]);
  const pullsText = run('gh', [
    'pr',
    'list',
    '-R',
    REPO,
    '--state',
    'all',
    '--limit',
    String(LIST_LIMIT),
    '--json',
    'number,state',
  ]);
  // The numbers are checked before anything is written, so a refused export leaves no directory.
  const index = JSON.parse(indexText);
  const pulls = JSON.parse(pullsText);
  const targets = exportTargets(requested, index, pulls);
  const dir = mkdtempSync(join(temp, PREFIX));
  const write = (name, text) => writeFileSync(join(dir, name), text, { mode: 0o600 });
  try {
    writeExport(write, indexText, pullsText, targets);
  } catch (error) {
    // A half-written export holds issue text at a path nobody was shown: remove it.
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  console.log(dir);
  console.log(`exported ${targets.length} issue(s): ${targets.join(' ') || '(none)'}`);
  for (const [name, list] of [
    ['issue index', index],
    ['pull-request list', pulls],
  ]) {
    if (list.length >= LIST_LIMIT) console.log(`note: the ${name} has ${LIST_LIMIT} entries and may be incomplete`);
  }
}

function writeExport(write, indexText, pullsText, targets) {
  write('index.json', indexText);
  write('pulls.json', pullsText);
  write('labels.json', run('gh', ['label', 'list', '-R', REPO, '--json', 'name,description']));
  write('files.txt', run('git', ['ls-files']));
  let dirty = false;
  try {
    run('git', ['diff', '--quiet', 'HEAD']);
  } catch {
    dirty = true;
  }
  write(
    'head.json',
    `${JSON.stringify({ head: run('git', ['rev-parse', '--short', 'HEAD']).trim(), uncommittedChanges: dirty })}\n`,
  );
  for (const number of targets) {
    write(`${number}.json`, run('gh', ['issue', 'view', String(number), '-R', REPO, '--json', ISSUE_FIELDS]));
  }
}

const digestOf = (text) => createHash('sha256').update(text).digest('hex');

function check(dirArg, numbers) {
  if (numbers.length === 0) throw new TriageError('check needs at least one issue number');
  const dir = exportDir(dirArg);
  const issueNumbers = numbersOf(JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8')), 'the issue index');
  const pullNumbers = numbersOf(JSON.parse(readFileSync(join(dir, 'pulls.json'), 'utf8')), 'the pull-request list');
  let allOk = true;
  for (const number of numbers) {
    const file = join(dir, `${number}.json`);
    let exported;
    if (existsSync(file) && lstatSync(file).isFile()) {
      const text = readFileSync(file, 'utf8');
      const { number: exportedNumber, updatedAt } = JSON.parse(text);
      exported = { number: exportedNumber, updatedAt, digest: digestOf(text) };
    }
    let current;
    if (exported !== undefined && !pullNumbers.includes(number)) {
      try {
        // The same fields as the export, compared by digest only (never printed): an edited or
        // deleted comment counts as a change even if it left updatedAt as it was.
        const text = run('gh', ['issue', 'view', String(number), '-R', REPO, '--json', ISSUE_FIELDS]);
        const { updatedAt, state } = JSON.parse(text);
        current = { updatedAt, state, digest: digestOf(text) };
      } catch {
        current = undefined;
      }
    }
    const result = checkBeforeActing(number, { issueNumbers, pullNumbers, exported, current });
    if (!result.startsWith('OK')) allOk = false;
    console.log(`#${number}: ${result}`);
  }
  if (!allOk) process.exitCode = 1;
}

const [command, ...rest] = process.argv.slice(2);
try {
  if (command === 'export') exportIssues(numbersFrom(rest));
  else if (command === 'check') check(rest[0], numbersFrom(rest.slice(1)));
  else throw new TriageError('usage: npm run triage:export [-- <n>…] | npm run triage:check -- <dir> <n>…');
} catch (error) {
  // Only this script's own messages: gh's and git's error output is discarded, and a JSON parse
  // error's message quotes the text it failed on, which can be an issue's.
  console.error(
    `triage: ${error instanceof TriageError ? error.message : 'a gh or git command failed, or an export file is not valid'}`,
  );
  process.exit(2);
}
