// The release check of CHANGELOG.md (TODO-069): `build:cli -- --release` refuses to build a version
// whose changes are not recorded. Kept apart from build-cli-package.mjs so it can be tested.

const REPOSITORY = 'https://github.com/LightSpeed-J/symqsl';
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A YYYY-MM-DD string that names a real calendar day. */
const isCalendarDate = (text) => {
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
};

// Words the [Unreleased] section uses before a release; the published section must not keep them.
const PRE_RELEASE_WORDING = /^To be released as |has not been tagged/m;

/**
 * The problems that stop `version` from being released with this CHANGELOG.md text: it must have
 * exactly one section `## [<version>] - YYYY-MM-DD` with a real date, and a link reference
 * `[<version>]: ` to the release tag `cli-v<version>` (or a comparison ending at it), as Keep a
 * Changelog expects. The date may not be later than `today` (UTC, YYYY-MM-DD) plus one day, and the
 * section may not keep the [Unreleased] section's pre-release wording. Returns an empty list when
 * the version can be released.
 */
export function changelogReleaseProblems(text, version, today = new Date().toISOString().slice(0, 10)) {
  const problems = [];
  const v = escape(version);
  const headings = [...text.matchAll(new RegExp(`^## \\[${v}\\](.*)$`, 'gm'))];
  if (headings.length === 0) {
    problems.push(
      `CHANGELOG.md has no section "## [${version}] - YYYY-MM-DD": rename "## [Unreleased]" to it and give the release date`,
    );
  } else if (headings.length > 1) {
    problems.push(`CHANGELOG.md has ${headings.length} sections for ${version}`);
  } else {
    const date = /^ - (\d{4}-\d{2}-\d{2})$/.exec(headings[0][1]);
    if (date === null || !isCalendarDate(date[1])) {
      problems.push(`CHANGELOG.md: the section for ${version} must read "## [${version}] - YYYY-MM-DD"`);
    } else if (new Date(`${date[1]}T00:00:00Z`).getTime() > new Date(`${today}T00:00:00Z`).getTime() + 86_400_000) {
      problems.push(`CHANGELOG.md: the release date ${date[1]} of ${version} is in the future`);
    }
    const start = headings[0].index;
    const next = text.slice(start + 1).search(/^## /m);
    const section = next === -1 ? text.slice(start) : text.slice(start, start + 1 + next);
    if (PRE_RELEASE_WORDING.test(section)) {
      problems.push(`CHANGELOG.md: the section for ${version} still says it is not released yet`);
    }
  }
  const link = new RegExp(
    `^\\[${v}\\]: ${escape(REPOSITORY)}/(releases/tag/cli-v${v}|compare/cli-v\\d+\\.\\d+\\.\\d+[0-9A-Za-z.+-]*\\.\\.\\.cli-v${v})$`,
    'm',
  );
  if (!link.test(text)) {
    problems.push(
      `CHANGELOG.md has no link "[${version}]: ${REPOSITORY}/releases/tag/cli-v${version}" (or a compare link ending at cli-v${version})`,
    );
  }
  return problems;
}
