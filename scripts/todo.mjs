// `npm run todo -- <command>`: edits todo/TODO.md and todo/archive/ the way todo/README.md says,
// then refuses to write if the result breaks a rule `npm run check:versioning` checks.
//
//   add <高|中|低> "<title>" "<summary>" ["<related links>"] [--start]
//   start|unstart|resume <id> ["<note>"]     進行中 / 未着手 / back from 保留 to 未着手
//   hold <id> "<note>"                       保留
//   note <id> "<note>"                       append "<today>: <note>" to the summary
//   priority <id> <高|中|低> "<reason>"      change the priority, noting the old one and why
//   done <id> ["<note>"]                     完了: move to archive/<month>.md and the 完了 index
//   drop <id> "<reason>"                     中止
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { addNote, addTask, completeTask, dropTask, normalizeId, setPriority, setState } from './todoEdit.mjs';
import { localDate, todoProblems } from './versioning.mjs';

const dir = fileURLToPath(new URL('../todo/', import.meta.url));
const args = process.argv.slice(2);
const start = args.includes('--start');
const [command, ...rest] = args.filter((arg) => arg !== '--start');
const today = localDate(new Date());

const todoPath = `${dir}TODO.md`;
const todoText = readFileSync(todoPath, 'utf8');
const original = Object.fromEntries(
  readdirSync(`${dir}archive`)
    .filter((name) => /^\d{4}-\d{2}\.md$/.test(name))
    .map((name) => [name, readFileSync(`${dir}archive/${name}`, 'utf8')]),
);

const archives = { ...original };

let todo;
const writes = {};
let message;
try {
  if (command !== 'add' && command !== undefined && rest[0] === undefined)
    throw new Error(`${command} needs a TODO ID`);
  const id = rest[0] === undefined || command === 'add' ? undefined : normalizeId(rest[0]);
  switch (command) {
    case 'add': {
      const [priority, title, summary, related] = rest;
      const result = addTask(
        todoText,
        archives,
        { priority, title, summary, related, state: start ? '進行中' : '未着手' },
        today,
      );
      [todo, message] = [result.text, `added ${result.id}`];
      break;
    }
    case 'start':
    case 'unstart':
    case 'resume':
    case 'hold':
      if (command === 'hold' && rest[1] === undefined) throw new Error('hold needs a note (why it waits)');
      if (command === 'resume' && !new RegExp(`^\\| ${id} \\| [^|]+ \\| 保留 \\|`, 'm').test(todoText))
        throw new Error(`${id} is not 保留 (use start or unstart)`);
      todo = setState(
        todoText,
        id,
        { start: '進行中', unstart: '未着手', resume: '未着手', hold: '保留' }[command],
        today,
        rest[1],
      );
      message = `${id}: ${command}`;
      break;
    case 'note':
      todo = addNote(todoText, id, rest[1], today);
      message = `${id}: note added`;
      break;
    case 'priority':
      if (rest[2] === undefined) throw new Error('priority needs <高|中|低> and a reason');
      todo = setPriority(todoText, id, rest[1], today, rest[2]);
      message = `${id}: 優先度 ${rest[1]}`;
      break;
    case 'done': {
      const result = completeTask(todoText, archives, id, today, rest[1]);
      todo = result.todo;
      writes[`${dir}archive/${result.file}`] = result.archive;
      archives[result.file] = result.archive;
      message = `${id}: 完了, moved to todo/archive/${result.file}${existsSync(`${dir}archive/${result.file}`) ? '' : ' (new file)'}`;
      break;
    }
    case 'drop':
      if (rest[1] === undefined) throw new Error('drop needs a reason');
      todo = dropTask(todoText, id, today, rest[1]);
      message = `${id}: 中止`;
      break;
    default:
      throw new Error(
        'usage: npm run todo -- add|start|unstart|resume|hold|note|priority|done|drop … (see scripts/todo.mjs)',
      );
  }
} catch (error) {
  console.error(`todo: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
}

// Only problems this edit introduces block it (an existing one is check:versioning's to report).
const before = new Set(todoProblems(todoText, original, today));
const added = todoProblems(todo, archives, today).filter((problem) => !before.has(problem));
if (added.length > 0) {
  console.error(`todo: not written, the result would break:\n${added.map((p) => `  - ${p}`).join('\n')}`);
  process.exit(1);
}
writes[todoPath] = todo;
for (const [path, text] of Object.entries(writes)) writeFileSync(path, text);
console.log(message);
