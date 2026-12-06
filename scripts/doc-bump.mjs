// Raises a versioned document's version (TODO-082): `npm run doc:bump -- <file> <patch|minor|major> "<summary>"`
// sets `| バージョン |` and `| 最終更新日 |` (today, local time) and appends the change-history row, so the
// three never disagree. For a document with an English translation it says the translation needs
// following too (that is a translation, not something a script can do).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { bumpDocument, localDate } from './versioning.mjs';

const [path, level, summary] = process.argv.slice(2);
if (path === undefined || !['patch', 'minor', 'major'].includes(level) || !summary) {
  console.error('usage: npm run doc:bump -- <docs/…/file.md> <patch|minor|major> "<summary of the change>"');
  process.exit(2);
}
const today = localDate(new Date()); // the project dates everything in local time
let result;
try {
  result = bumpDocument(readFileSync(path, 'utf8'), level, today, summary);
} catch (error) {
  console.error(`doc:bump: ${path}: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
const { text, version } = result;
writeFileSync(path, text);
console.log(`${path}: ${version} (${today})`);
const translation = path.replace(/\.md$/, '.en.md');
if (existsSync(translation))
  console.log(
    `${translation}: follow this change, set "Translated from" to ${version} (${today}) and add a translation-history row`,
  );
