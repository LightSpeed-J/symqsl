// The pure parts of `npm run triage:*` (scripts/triage.mjs): which numbers may be exported or acted
// on, and what the check before acting reports. Nothing here reads issue text: only numbers, states,
// `updatedAt` strings and content digests (docs/project-management/issue-triage.md, TODO-098).
import { isAbsolute, relative, sep } from 'node:path';

/** An error whose message names only numbers and this module's own words, safe to print. */
export class TriageError extends Error {}

/** The largest list `gh … --limit 500` returns: with that many entries the list may be incomplete. */
export const LIST_LIMIT = 500;

/** A decimal issue number as typed (no sign, no leading zero, at most 7 digits), or undefined. */
export function parseIssueNumber(text) {
  return /^[1-9]\d{0,6}$/.test(text) ? Number(text) : undefined;
}

/** The numbers in an exported `gh issue list` / `gh pr list` file (anything else is refused). */
export function numbersOf(list, what) {
  if (!Array.isArray(list)) throw new TriageError(`${what} is not a list`);
  return list.map((entry) => {
    if (typeof entry !== 'object' || entry === null || !Number.isSafeInteger(entry.number) || entry.number < 1) {
      throw new TriageError(`${what} has an entry without a valid number`);
    }
    return entry.number;
  });
}

/**
 * Where a number stands: an issue in the index (`issue`), a pull request (`pr`, never a target), or
 * in neither list (`unknown`: not "nonexistent" when a list may be incomplete).
 */
export function kindOf(number, issueNumbers, pullNumbers) {
  if (pullNumbers.includes(number)) return 'pr';
  return issueNumbers.includes(number) ? 'issue' : 'unknown';
}

/**
 * The issues to export: the numbers asked for, else every open issue in the index. Refuses a pull
 * request or a number the index does not have, so nothing else is ever fetched.
 */
export function exportTargets(requested, index, pulls) {
  const issueNumbers = numbersOf(index, 'the issue index');
  const pullNumbers = numbersOf(pulls, 'the pull-request list');
  const numbers =
    requested.length > 0 ? requested : index.filter((entry) => entry.state === 'OPEN').map((entry) => entry.number);
  for (const number of numbers) {
    const kind = kindOf(number, issueNumbers, pullNumbers);
    if (kind === 'pr') throw new TriageError(`#${number} is a pull request, not an issue`);
    if (kind === 'unknown') throw new TriageError(`#${number} is not in the issue index`);
  }
  return [...new Set(numbers)].sort((a, b) => a - b);
}

/** Whether `dir` is `parent` or below it (both absolute, already resolved with realpath). */
export function inside(dir, parent) {
  const path = relative(parent, dir);
  return path === '' || (path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}

const nonEmpty = (value) => typeof value === 'string' && value !== '';

/**
 * The check right before acting on an issue: it must be an exported issue (not a pull request) that
 * has not changed since it was exported: the same `updatedAt` and the same content (`digest`, of the
 * same fields as the export). `exported` is `{ number, updatedAt, digest }` from its export file,
 * `current` is `{ updatedAt, state, digest }` from GitHub now.
 */
export function checkBeforeActing(number, { issueNumbers, pullNumbers, exported, current }) {
  const kind = kindOf(number, issueNumbers, pullNumbers);
  if (kind === 'pr') return 'NG: a pull request, never a target';
  if (kind === 'unknown') return 'NG: not in the exported issue index';
  if (exported === undefined) return 'NG: not exported (export and triage it first)';
  if (exported.number !== number || !nonEmpty(exported.updatedAt)) return 'NG: its export file is not valid';
  if (current === undefined || !nonEmpty(current.updatedAt)) return 'NG: could not read its current state';
  if (current.updatedAt !== exported.updatedAt || current.digest !== exported.digest) {
    return 'NG: changed since the export (export and triage it again)';
  }
  return `OK (${current.state === 'OPEN' ? 'open' : 'closed'})`;
}
