// `npm run review:log -- <qa|security> "<scope>" <rounds> "<result>" "<critical/high>" "<remaining>" "<history summary>"`
// adds a row to the record table (quality-assurance.md §8 or security-review.md §8) and raises the
// document's minor version with the history summary, as `npm run doc:bump` does (once per commit: if
// this commit already raised it, the summary extends that history row).
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { assertCellText } from './todoEdit.mjs';
import { bumpDocument, localDate, parseVersionedDocument } from './versioning.mjs';

const FILES = {
  qa: 'docs/project-management/quality-assurance.md',
  security: 'docs/project-management/security-review.md',
};
const [kind, scope, rounds, result, criticalHigh, remaining, summary] = process.argv.slice(2);
const path = FILES[kind];
const today = localDate(new Date());
try {
  if (path === undefined || !/^\d+$/.test(rounds ?? '')) throw new Error('usage: see scripts/review-log.mjs');
  const cells = [today, scope, rounds, result, criticalHigh, remaining].map((cell, i) =>
    i === 0 || i === 2
      ? cell
      : assertCellText(cell, ['', 'the scope', '', 'the result', 'critical/high', 'remaining'][i]),
  );
  const lines = readFileSync(path, 'utf8').split('\n');
  const header = lines.findIndex((line) => line.startsWith('| 日付 | 対象範囲 | ラウンド数 |'));
  if (header === -1) throw new Error(`${path} has no record table`);
  let last = header + 1;
  while (lines[last + 1]?.startsWith('| ')) last++;
  lines.splice(last + 1, 0, `| ${cells.join(' | ')} |`);
  const note = assertCellText(summary, 'the history summary');
  let committed;
  try {
    const head = execFileSync('git', ['show', `HEAD:${path}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    committed = parseVersionedDocument(head).version;
  } catch {
    committed = undefined;
  }
  const current = parseVersionedDocument(lines.join('\n')).version;
  if (committed !== undefined && current !== committed) {
    const last = lines.findLastIndex((line) => line.startsWith(`| ${current} | `));
    lines[last] = `${lines[last].slice(0, -2)}。${note} |`;
    writeFileSync(path, lines.join('\n'));
    console.log(`${path}: record added, ${current} (already raised in this commit; its history row extended)`);
  } else {
    const { text, version } = bumpDocument(lines.join('\n'), 'minor', today, note);
    writeFileSync(path, text);
    console.log(`${path}: record added, ${version} (${today})`);
  }
} catch (error) {
  console.error(`review:log: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
