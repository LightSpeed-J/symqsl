// `build:cli -- --release` refuses a version CHANGELOG.md does not record (TODO-069).
import { describe, expect, it } from 'vitest';
import { changelogReleaseProblems } from './changelog.mjs';

const TODAY = '2026-12-20';
const TAG = 'https://github.com/LightSpeed-J/symqsl/releases/tag/cli-v0.1.0';
const released = `# Changelog\n\n## [Unreleased]\n\n## [0.1.0] - 2026-12-20\n\n### Added\n\n- Things.\n\n[Unreleased]: https://github.com/LightSpeed-J/symqsl/compare/cli-v0.1.0...HEAD\n[0.1.0]: ${TAG}\n`;

describe('the CHANGELOG.md release check', () => {
  it('accepts a dated section with a link to its tag', () => {
    expect(changelogReleaseProblems(released, '0.1.0', TODAY)).toEqual([]);
  });

  it('accepts a compare link ending at the tag', () => {
    const text = released.replace(
      `[0.1.0]: ${TAG}`,
      '[0.1.0]: https://github.com/LightSpeed-J/symqsl/compare/cli-v0.1.0-rc.1...cli-v0.1.0',
    );
    expect(changelogReleaseProblems(text, '0.1.0', TODAY)).toEqual([]);
  });

  it('refuses the version while its changes are still under Unreleased', () => {
    const unreleased = `# Changelog

## [Unreleased]

To be released as 0.1.0.

### Added

- Things.

[Unreleased]: https://github.com/LightSpeed-J/symqsl/commits/main
`;
    const problems = changelogReleaseProblems(unreleased, '0.1.0', TODAY).join('\n');
    expect(problems).toContain('no section "## [0.1.0] - YYYY-MM-DD"');
    expect(problems).toContain('no link "[0.1.0]:');
  });

  it('refuses a section that keeps the pre-release wording, and a future date', () => {
    const stale = released.replace('### Added', 'To be released as 0.1.0. It has not been tagged yet.\n\n### Added');
    expect(changelogReleaseProblems(stale, '0.1.0', TODAY)).toHaveLength(1);
    expect(changelogReleaseProblems(released, '0.1.0', '2026-12-19')).toEqual([]);
    expect(changelogReleaseProblems(released, '0.1.0', '2026-12-18')).toHaveLength(1);
  });

  it('refuses a missing, malformed or impossible date', () => {
    for (const heading of [
      '## [0.1.0]',
      '## [0.1.0] - 2026-13-01',
      '## [0.1.0] - 2026-02-30',
      '## [0.1.0] – 2026-12-20',
    ]) {
      const problems = changelogReleaseProblems(released.replace('## [0.1.0] - 2026-12-20', heading), '0.1.0', TODAY);
      expect(problems, heading).toHaveLength(1);
    }
  });

  it('refuses two sections for one version, and another version', () => {
    expect(
      changelogReleaseProblems(released.replace('## [Unreleased]', '## [0.1.0] - 2026-12-19'), '0.1.0', TODAY),
    ).toHaveLength(1);
    expect(changelogReleaseProblems(released, '0.1.1', TODAY)).toHaveLength(2);
    // The dots in 0.1.0 are literal: 0x1x0 is another version.
    expect(changelogReleaseProblems(released.replaceAll('0.1.0', '0x1x0'), '0.1.0', TODAY)).toHaveLength(2);
  });

  it('refuses a link to another repository or tag', () => {
    for (const link of [
      '[0.1.0]: https://github.com/someone-else/symqsl/releases/tag/cli-v0.1.0',
      '[0.1.0]: https://github.com/LightSpeed-J/symqsl/releases/tag/v0.1.0',
      '[0.1.0]: https://github.com/LightSpeed-J/symqsl/compare/cli-v0.1.0...HEAD',
    ]) {
      expect(changelogReleaseProblems(released.replace(`[0.1.0]: ${TAG}`, link), '0.1.0', TODAY), link).toHaveLength(1);
    }
  });
});
