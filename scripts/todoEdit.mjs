// Edits todo/TODO.md and todo/archive/*.md the way todo/README.md says (pure functions; the
// command is scripts/todo.mjs). Rows have 8 cells: ID, タイトル, 状態, 優先度, 起票日, 更新日, 概要, 関連.

const ROW = /^\| (TODO-\d{3,}) \| /;
const STATES = { 進行中: 0, 未着手: 1 };
const PRIORITIES = { 高: 0, 中: 1, 低: 2 };
const TABLE_HEAD =
  '| ID | タイトル | 状態 | 優先度 | 起票日 | 更新日 | 概要 | 関連 |\n|---|---|---|---|---|---|---|---|';

const cellsOf = (line) => line.slice(2, -2).split(' | ');
const lineOf = (cells) => `| ${cells.join(' | ')} |`;
const idNumber = (id) => Number(id.slice('TODO-'.length));

/** `82`, `082` or `TODO-082` → `TODO-082`. */
export function normalizeId(text) {
  const match = /^(?:TODO-)?(\d+)$/.exec(String(text).trim());
  if (match === null) throw new Error(`not a TODO ID: ${text}`);
  return `TODO-${match[1].padStart(3, '0')}`;
}

/** Text that goes into a table cell: one line, no `|`. */
export function assertCellText(text, what) {
  if (typeof text !== 'string' || text.trim() === '') throw new Error(`${what} is empty`);
  if (/[|\n\r]/.test(text)) throw new Error(`${what} must be one line without "|"`);
  return text.trim();
}

/** The [start, end) line range of the section headed `## <name>`. */
function sectionRange(lines, name) {
  const start = lines.findIndex((line) => line.startsWith(`## ${name}`));
  if (start === -1) throw new Error(`todo/TODO.md has no "## ${name}" section`);
  let end = lines.findIndex((line, i) => i > start && line.startsWith('## '));
  if (end === -1) end = lines.length;
  return [start, end];
}

const rowIndexes = (lines, [start, end]) =>
  lines.flatMap((line, i) => (i > start && i < end && ROW.test(line) ? [i] : []));

/** The highest ID used anywhere, plus one. */
export function nextId(todoText, archives) {
  let max = 0;
  for (const text of [todoText, ...Object.values(archives)])
    for (const match of text.matchAll(/^\| TODO-(\d{3,}) \| /gm)) max = Math.max(max, Number(match[1]));
  return `TODO-${String(max + 1).padStart(3, '0')}`;
}

/** The line of `id` in the 進行中・未着手, 保留 or 中止 table (never the 完了 index). */
function findRow(lines, id) {
  for (const name of ['進行中・未着手', '保留', '中止']) {
    const index = rowIndexes(lines, sectionRange(lines, name)).find((i) => lines[i].startsWith(`| ${id} | `));
    if (index === undefined) continue;
    if (cellsOf(lines[index]).length !== 8) throw new Error(`${id}: the row does not have 8 cells`);
    return index;
  }
  throw new Error(`${id} is not an active, held or dropped task in todo/TODO.md (finished tasks are archived)`);
}

const activeOrder = (a, b) =>
  PRIORITIES[a[3]] - PRIORITIES[b[3]] || STATES[a[2]] - STATES[b[2]] || idNumber(a[0]) - idNumber(b[0]);

/** Rewrites the 進行中・未着手 table's rows into the documented order (priority, state, ID). */
function sortActive(lines) {
  const indexes = rowIndexes(lines, sectionRange(lines, '進行中・未着手'));
  const rows = indexes.map((i) => cellsOf(lines[i])).sort(activeOrder);
  indexes.forEach((lineIndex, k) => (lines[lineIndex] = lineOf(rows[k])));
}

/** Inserts `line` into the table of section `name`, keeping ID order (creates the table if empty). */
function insertById(lines, name, line) {
  const range = sectionRange(lines, name);
  const rows = rowIndexes(lines, range);
  if (rows.length === 0) {
    const placeholder = lines.findIndex((l, i) => i > range[0] && i < range[1] && l.trim() === '（なし）');
    const table = [...TABLE_HEAD.split('\n'), line];
    if (placeholder !== -1) lines.splice(placeholder, 1, ...table);
    else lines.splice(range[0] + 1, 0, '', ...table);
    return;
  }
  const id = idNumber(cellsOf(line)[0]);
  const after = rows.find((i) => idNumber(cellsOf(lines[i])[0]) > id);
  lines.splice(after ?? rows[rows.length - 1] + 1, 0, line);
}

const withNote = (cells, today, note) => {
  if (note !== undefined) cells[6] = `${cells[6]} ${today}: ${assertCellText(note, 'the note')}`;
  return cells;
};

/** Adds a task; returns the new text and its ID. */
export function addTask(todoText, archives, { priority, title, summary, related = '', state = '未着手' }, today) {
  if (!(priority in PRIORITIES)) throw new Error('priority is 高, 中 or 低');
  if (!(state in STATES)) throw new Error('a new task is 未着手 or 進行中');
  const id = nextId(todoText, archives);
  const cells = [
    id,
    assertCellText(title, 'the title'),
    state,
    priority,
    today,
    today,
    assertCellText(summary, 'the summary'),
    related === '' ? '' : assertCellText(related, 'the related links'),
  ];
  const lines = todoText.split('\n');
  insertById(lines, '進行中・未着手', lineOf(cells));
  sortActive(lines);
  return { text: lines.join('\n'), id };
}

/** Sets an active or held task's state (進行中, 未着手 or 保留), moving it between the tables. */
export function setState(todoText, id, state, today, note) {
  if (!(state in STATES) && state !== '保留') throw new Error('state is 進行中, 未着手 or 保留');
  const lines = todoText.split('\n');
  const index = findRow(lines, id);
  const cells = withNote(cellsOf(lines[index]), today, note);
  if (!(cells[2] in STATES) && cells[2] !== '保留') throw new Error(`${id} is ${cells[2]}`);
  const wasHeld = cells[2] === '保留';
  [cells[2], cells[5]] = [state, today];
  if (wasHeld === (state === '保留')) lines[index] = lineOf(cells);
  else {
    lines.splice(index, 1);
    insertById(lines, state === '保留' ? '保留' : '進行中・未着手', lineOf(cells));
  }
  sortActive(lines);
  return lines.join('\n');
}

/** Changes a task's priority (高/中/低), recording why in a dated note; the row moves to its sorted place. */
export function setPriority(todoText, id, priority, today, note) {
  if (!(priority in PRIORITIES)) throw new Error('priority is 高, 中 or 低');
  const lines = todoText.split('\n');
  const index = findRow(lines, id);
  const cells = cellsOf(lines[index]);
  if (!(cells[2] in STATES) && cells[2] !== '保留') throw new Error(`${id} is ${cells[2]}`);
  if (cells[3] === priority) throw new Error(`${id} is already ${priority}`);
  const noted = withNote(cells, today, `優先度を${cells[3]}から${priority}に変更。${assertCellText(note, 'the note')}`);
  [noted[3], noted[5]] = [priority, today];
  lines[index] = lineOf(noted);
  sortActive(lines);
  return lines.join('\n');
}

/** Appends a dated note to a task's summary and updates its date. */
export function addNote(todoText, id, note, today) {
  const lines = todoText.split('\n');
  const index = findRow(lines, id);
  const cells = withNote(cellsOf(lines[index]), today, assertCellText(note, 'the note'));
  cells[5] = today;
  lines[index] = lineOf(cells);
  sortActive(lines);
  return lines.join('\n');
}

/** Relative links in a row moved from todo/TODO.md into todo/archive/. */
export function relinkForArchive(text) {
  return text.replace(/\]\(([^)\s]+)\)/g, (whole, target) => {
    if (/^[a-z]+:/i.test(target)) return whole;
    if (target.startsWith('#')) return `](../TODO.md${target})`;
    if (target.startsWith('archive/')) return `](${target.slice('archive/'.length)})`;
    return `](../${target})`;
  });
}

const archiveHeader = (month) => {
  const [year, mm] = month.split('-');
  return `# 完了したタスク（${year}年${Number(mm)}月）\n\n[TODO.md](../TODO.md)から移した、${year}年${Number(mm)}月に完了したタスク（更新日の月で分けた）。運用ルールは[README.md](../README.md)を参照。内容は移したときのままで、書き換えない。\n\n${TABLE_HEAD}\n`;
};

/**
 * Completes a task: its row goes to the top of archive/<month>.md, an index line to the top of the
 * 完了 index, and TODO.md's section links to it point at the archive file.
 */
export function completeTask(todoText, archives, id, today, note) {
  const lines = todoText.split('\n');
  const index = findRow(lines, id);
  const cells = withNote(cellsOf(lines[index]), today, note);
  if (!(cells[2] in STATES) && cells[2] !== '保留') throw new Error(`${id} is ${cells[2]}`);
  [cells[2], cells[5]] = ['完了', today];
  lines.splice(index, 1);
  const month = today.slice(0, 7);
  const file = `${month}.md`;
  const [start, end] = sectionRange(lines, '完了');
  const separator = lines.findIndex((line, i) => i > start && i < end && line.startsWith('|---'));
  if (separator === -1) throw new Error('todo/TODO.md: the 完了 index has no table');
  lines.splice(separator + 1, 0, `| ${id} | ${cells[1]} | ${cells[3]} | ${today} | [${month}](archive/${file}) |`);
  const todo = lines.join('\n').replaceAll(new RegExp(`\\[${id}\\]\\(#[^)]*\\)`, 'g'), `[${id}](archive/${file})`);
  const archive = archives[file] ?? archiveHeader(month);
  const archiveLines = archive.split('\n');
  const head = archiveLines.findIndex((line) => line.startsWith('|---'));
  archiveLines.splice(head + 1, 0, relinkForArchive(lineOf(cells)));
  return { todo, file, archive: archiveLines.join('\n') };
}

/** Drops a task: it moves to the 中止 table with the reason. */
export function dropTask(todoText, id, today, reason) {
  const lines = todoText.split('\n');
  const index = findRow(lines, id);
  const cells = withNote(cellsOf(lines[index]), today, reason);
  if (!(cells[2] in STATES) && cells[2] !== '保留') throw new Error(`${id} is ${cells[2]}`);
  [cells[2], cells[5]] = ['中止', today];
  lines.splice(index, 1);
  insertById(lines, '中止', lineOf(cells));
  return lines.join('\n');
}
