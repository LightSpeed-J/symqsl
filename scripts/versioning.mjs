// Mechanical checks of how documents, todo/ and the packages record their versions and history
// (TODO-082). Pure functions over file texts, so they can be tested; scripts/check-versioning.mjs
// reads the files (working tree or the git index) and a base commit, and runs them.

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

/** YYYY-MM-DD of `date` in the local time zone. */
export const localDate = (date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

const isCalendarDate = (text) => {
  if (!DATE.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
};
const isAfter = (date, today) =>
  new Date(`${date}T00:00:00Z`).getTime() > new Date(`${today}T00:00:00Z`).getTime() + DAY_MS;

/** Negative, zero or positive, as `a` is lower than, equal to or higher than `b` (x.y.z). */
export function compareVersions(a, b) {
  const [x, y] = [SEMVER.exec(a), SEMVER.exec(b)];
  if (x === null || y === null) throw new Error(`not a version: ${x === null ? a : b}`);
  for (let i = 1; i <= 3; i++) if (Number(x[i]) !== Number(y[i])) return Number(x[i]) - Number(y[i]);
  return 0;
}

/** The text after the last level-2 heading that matches `heading`, or undefined. */
const sectionAfter = (text, heading) => {
  const matches = [...text.matchAll(new RegExp(`^## .*${heading}.*$`, 'gm'))];
  return matches.length === 0 ? undefined : text.slice(matches.at(-1).index);
};

// ---------------------------------------------------------------------------------------------
// Japanese documents with a version: `| バージョン | x.y.z |`, `| 最終更新日 | YYYY-MM-DD |`, and a
// "変更履歴" section whose table rows read `| x.y.z | YYYY-MM-DD | … |`.

/** Whether `text` is a versioned (Japanese) document. */
export const isVersionedDocument = (text) => /^\| バージョン \| /m.test(text);

/** The header version, last-updated date and history rows of a versioned document. */
export function parseVersionedDocument(text) {
  const version = /^\| バージョン \| (\S+) \|/m.exec(text)?.[1];
  const updated = /^\| 最終更新日 \| (\S+) \|/m.exec(text)?.[1];
  const history = sectionAfter(text, '変更履歴');
  const rows =
    history === undefined
      ? []
      : [...history.matchAll(/^\| (\d+\.\d+\.\d+) \| (\S+) \|.*$/gm)].map((m) => ({
          version: m[1],
          date: m[2],
          line: m[0],
        }));
  return { version, updated, hasHistory: history !== undefined, rows };
}

/** Problems in one versioned document on its own. */
export function documentProblems(path, text, today) {
  const problems = [];
  const doc = parseVersionedDocument(text);
  if (doc.version === undefined || !SEMVER.test(doc.version))
    return [`${path}: the header has no version x.y.z ("| バージョン | x.y.z |")`];
  if (!doc.hasHistory) return [`${path}: no "変更履歴" section`];
  if (doc.rows.length === 0) return [`${path}: the change history has no rows`];
  const last = doc.rows.at(-1);
  if (last.version !== doc.version)
    problems.push(`${path}: the header says ${doc.version}, the last history row ${last.version}`);
  if (doc.updated !== last.date)
    problems.push(`${path}: 最終更新日 ${String(doc.updated)} differs from the last history row's date ${last.date}`);
  doc.rows.forEach((row, i) => {
    if (!isCalendarDate(row.date)) problems.push(`${path}: history row ${row.version} has no valid date`);
    else if (isAfter(row.date, today)) problems.push(`${path}: history row ${row.version} is dated in the future`);
    if (i === 0) return;
    const previous = doc.rows[i - 1];
    if (compareVersions(row.version, previous.version) <= 0)
      problems.push(`${path}: history row ${row.version} does not follow ${previous.version} in ascending order`);
    if (row.date < previous.date)
      problems.push(`${path}: history row ${row.version} is dated before ${previous.version}`);
  });
  return problems;
}

// ---------------------------------------------------------------------------------------------
// English translations (*.en.md): `| Translated from | [`x.md`](x.md) version x.y.z (YYYY-MM-DD) |`
// and a "Translation history" section with rows `| YYYY-MM-DD | `x.md` x.y.z | … |`.

export function parseTranslation(text) {
  const header = /^\| Translated from \| \[`([^`]+)`\]\([^)]*\) version (\S+) \((\S+)\) \|/m.exec(text);
  const history = sectionAfter(text, 'Translation history');
  const rows =
    history === undefined
      ? []
      : [...history.matchAll(/^\| (\S+) \| `([^`]+)` (\d+\.\d+\.\d+) \|.*$/gm)].map((m) => ({
          date: m[1],
          source: m[2],
          version: m[3],
          line: m[0],
        }));
  return { source: header?.[1], version: header?.[2], date: header?.[3], hasHistory: history !== undefined, rows };
}

/** Problems in an English translation, checked against its Japanese original. */
export function translationProblems(path, text, originalText, today) {
  const problems = [];
  const translation = parseTranslation(text);
  if (translation.version === undefined)
    return [`${path}: no "| Translated from | [\`x.md\`](x.md) version x.y.z (YYYY-MM-DD) |" header`];
  const original = parseVersionedDocument(originalText);
  if (translation.version !== original.version)
    problems.push(
      `${path}: translated from ${translation.source} ${translation.version}, but that is now ${String(original.version)}`,
    );
  const originalRow = original.rows.find((row) => row.version === translation.version);
  if (originalRow !== undefined && originalRow.date !== translation.date)
    problems.push(
      `${path}: the header dates ${translation.version} ${translation.date}, the original's history ${originalRow.date}`,
    );
  if (!translation.hasHistory || translation.rows.length === 0)
    return [...problems, `${path}: no "Translation history" rows`];
  const last = translation.rows.at(-1);
  if (last.version !== translation.version)
    problems.push(
      `${path}: the last translation-history row follows ${last.version}, the header ${translation.version}`,
    );
  translation.rows.forEach((row, i) => {
    if (!isCalendarDate(row.date)) problems.push(`${path}: translation-history row ${row.version} has no valid date`);
    else if (isAfter(row.date, today))
      problems.push(`${path}: translation-history row ${row.version} is dated in the future`);
    if (i > 0 && row.date < translation.rows[i - 1].date)
      problems.push(`${path}: translation-history row ${row.version} is dated before the row above it`);
  });
  return problems;
}

// ---------------------------------------------------------------------------------------------
// Changes against a base commit: history is append-only, and a changed document gets a new version.

/** Whether the rows of `before` are, unchanged and in order, the first rows of `after`. */
const keepsRows = (before, after) => before.every((row, i) => after[i]?.line === row.line);

/** Problems in how a versioned document changed since `baseText` (undefined: a new document). */
export function documentChangeProblems(path, baseText, text) {
  if (baseText === undefined || baseText === text) return [];
  if (isVersionedDocument(baseText) && !isVersionedDocument(text))
    return [`${path}: the \`| バージョン |\` header was removed (the document would leave every check)`];
  const [before, after] = [parseVersionedDocument(baseText), parseVersionedDocument(text)];
  const problems = [];
  if (!keepsRows(before.rows, after.rows))
    problems.push(`${path}: a committed change-history row was changed or removed (history is append-only)`);
  if (
    before.version !== undefined &&
    after.version !== undefined &&
    SEMVER.test(before.version) &&
    SEMVER.test(after.version) &&
    compareVersions(after.version, before.version) <= 0
  )
    problems.push(`${path}: changed since the base commit, but the version is still ${after.version}: raise it`);
  return problems;
}

/** Problems in how an English translation changed since `baseText` (undefined: a new file). */
export function translationChangeProblems(path, baseText, text) {
  if (baseText === undefined || baseText === text) return [];
  const [before, after] = [parseTranslation(baseText), parseTranslation(text)];
  const problems = [];
  if (!keepsRows(before.rows, after.rows))
    problems.push(`${path}: a committed translation-history row was changed or removed (history is append-only)`);
  if (after.rows.length <= before.rows.length)
    problems.push(`${path}: changed since the base commit, but no translation-history row was added`);
  return problems;
}

/** Problems in how a todo/archive file changed: its rows are frozen, new ones go on top (todo/README.md). */
export function archiveChangeProblems(path, baseText, text) {
  if (baseText === undefined || baseText === text) return [];
  const rows = (t) => t.split('\n').filter((line) => line.startsWith('| TODO-'));
  const [before, after] = [rows(baseText), rows(text)];
  const added = after.length - before.length;
  if (added < 0 || before.some((line, i) => after[i + added] !== line))
    return [`${path}: an archived row was changed or removed (archived rows are not rewritten; add new ones on top)`];
  return [];
}

// ---------------------------------------------------------------------------------------------
// todo/: TODO.md (active, 保留 and 中止 tables with 8 columns, a 完了 index with 5) and archive/*.md.

const STATES = { 進行中: 0, 未着手: 1 };
const PRIORITIES = { 高: 0, 中: 1, 低: 2 };

const tableRows = (text) =>
  text
    .split('\n')
    .filter((line) => /^\| TODO-\d{3,} \|/.test(line))
    .map((line) => line.split(' | ').map((cell) => cell.replace(/^\| |\s\|$/g, '').trim()));

/** Problems in todo/TODO.md and the archive files (`archives`: file name → text). */
export function todoProblems(todoText, archives, today) {
  const problems = [];
  let heading = '';
  for (const line of todoText.split('\n')) {
    if (line.startsWith('## ')) heading = line;
    const match = /^\| (TODO-\d{3,}) \|/.exec(line);
    const expected = heading.startsWith('## 完了') ? 5 : 8;
    if (match !== null && line.split(' | ').length !== expected)
      problems.push(`todo/TODO.md: the row of ${match[1]} has ${line.split(' | ').length} cells, not ${expected}`);
  }
  const section = (name) => {
    const start = todoText.search(new RegExp(`^## ${name}`, 'm'));
    if (start === -1) return '';
    const rest = todoText.slice(start + 1);
    const end = rest.search(/^## /m);
    return end === -1 ? rest : rest.slice(0, end);
  };
  const seen = new Map();
  const note = (id, where) => {
    if (seen.has(id)) problems.push(`todo: ${id} appears in ${seen.get(id)} and in ${where}`);
    else seen.set(id, where);
  };
  const checkDates = (where, row) => {
    const [id, , , , created, updated] = row;
    for (const date of [created, updated])
      if (!isCalendarDate(date)) problems.push(`${where}: ${id} has an invalid date ${date}`);
    if (isCalendarDate(created) && isCalendarDate(updated)) {
      if (updated < created) problems.push(`${where}: ${id} was updated before it was created`);
      if (isAfter(updated, today)) problems.push(`${where}: ${id} is updated in the future`);
    }
  };

  const active = tableRows(section('進行中・未着手'));
  active.forEach((row, i) => {
    const [id, , state, priority] = row;
    note(id, 'TODO.md (進行中・未着手)');
    if (!(state in STATES)) problems.push(`todo/TODO.md: ${id} is ${state} but sits in 進行中・未着手`);
    if (!(priority in PRIORITIES)) problems.push(`todo/TODO.md: ${id} has an unknown priority ${priority}`);
    checkDates('todo/TODO.md', row);
    if (i === 0) return;
    const [previousId, , previousState, previousPriority] = active[i - 1];
    const key = (p, s, n) => [PRIORITIES[p] ?? 9, STATES[s] ?? 9, n];
    const [a, b] = [key(previousPriority, previousState, previousId), key(priority, state, id)];
    if (a[0] > b[0] || (a[0] === b[0] && (a[1] > b[1] || (a[1] === b[1] && a[2] > b[2]))))
      problems.push(`todo/TODO.md: ${id} is out of order (priority 高→中→低, then 進行中→未着手, then ID)`);
  });
  for (const [name, state] of [
    ['保留', '保留'],
    ['中止', '中止'],
  ]) {
    for (const row of tableRows(section(name))) {
      note(row[0], `TODO.md (${name})`);
      if (row[2] !== state) problems.push(`todo/TODO.md: ${row[0]} is ${row[2]} but sits in ${name}`);
      checkDates('todo/TODO.md', row);
    }
  }

  const archived = new Map();
  for (const [file, text] of Object.entries(archives)) {
    const month = /(\d{4}-\d{2})\.md$/.exec(file)?.[1];
    for (const row of tableRows(text)) {
      const [id, title, state, priority, , updated] = row;
      note(id, `archive/${file}`);
      archived.set(id, { title, priority, updated, file });
      if (state !== '完了' && state !== '中止') problems.push(`todo/archive/${file}: ${id} is ${state}`);
      if (month !== undefined && !updated.startsWith(month))
        problems.push(`todo/archive/${file}: ${id} was updated ${updated}, not in ${month}`);
      checkDates(`todo/archive/${file}`, row);
    }
  }
  const indexed = new Set();
  for (const [id, title, priority, date, link] of tableRows(section('完了'))) {
    indexed.add(id);
    const entry = archived.get(id);
    if (entry === undefined) {
      problems.push(`todo/TODO.md: the 完了 index lists ${id}, which no archive file has`);
      continue;
    }
    if (entry.title !== title || entry.priority !== priority || entry.updated !== date)
      problems.push(`todo/TODO.md: the 完了 index entry for ${id} differs from its archived row`);
    if (!link.includes(`archive/${entry.file}`))
      problems.push(`todo/TODO.md: the 完了 index links ${id} to the wrong archive file`);
  }
  for (const id of archived.keys())
    if (!indexed.has(id)) problems.push(`todo/TODO.md: ${id} is archived but not in the 完了 index`);
  for (const match of todoText.matchAll(/\[(TODO-\d{3,})\]\(#[^)]*\)/g))
    if (archived.has(match[1]))
      problems.push(`todo/TODO.md: a link to ${match[1]} points at a section, but it is archived`);
  for (const match of todoText.matchAll(/\[(TODO-\d{3,})\]\((?:\.\.\/)*(?:archive\/)?\d{4}-\d{2}\.md[^)]*\)/g))
    if (!archived.has(match[1]))
      problems.push(`todo/TODO.md: a link to ${match[1]} points at an archive file, but it is not archived`);
  return problems;
}

// ---------------------------------------------------------------------------------------------

/** The repository and the CLI package share one version (TODO-069). */
export function packageProblems(rootPackage, lock, cliPackage) {
  const versions = {
    'package.json': rootPackage.version,
    'package-lock.json': lock.version,
    'package-lock.json (packages[""])': lock.packages?.['']?.version,
    'packaging/cli/package.json': cliPackage.version,
  };
  const distinct = new Set(Object.values(versions));
  return distinct.size === 1
    ? []
    : [
        `the versions differ: ${Object.entries(versions)
          .map(([file, version]) => `${file} ${String(version)}`)
          .join(', ')}`,
      ];
}

/** `text` with its version raised by `level` (patch, minor or major), dated `today`, and a history row for `summary`. */
export function bumpDocument(text, level, today, summary) {
  const doc = parseVersionedDocument(text);
  if (doc.version === undefined || !SEMVER.test(doc.version) || doc.rows.length === 0)
    throw new Error('not a versioned document with a change history');
  if (summary.includes('\n') || summary.includes('|')) throw new Error('the summary must be one line without "|"');
  const [major, minor, patch] = doc.version.split('.').map(Number);
  const version =
    level === 'major'
      ? `${major + 1}.0.0`
      : level === 'minor'
        ? `${major}.${minor + 1}.0`
        : `${major}.${minor}.${patch + 1}`;
  const last = doc.rows.at(-1).line;
  const at = text.lastIndexOf(last) + last.length;
  const bumped = (text.slice(0, at) + `\n| ${version} | ${today} | ${summary} |` + text.slice(at))
    .replace(/^\| バージョン \| \S+ \|/m, `| バージョン | ${version} |`)
    .replace(/^\| 最終更新日 \| \S+ \|/m, `| 最終更新日 | ${today} |`);
  return { text: bumped, version };
}
