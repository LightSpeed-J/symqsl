// The version and history checks (TODO-082) catch the mistakes found by hand on 2026-12-06.
import { describe, expect, it } from 'vitest';
import {
  archiveChangeProblems,
  bumpDocument,
  compareVersions,
  documentChangeProblems,
  documentProblems,
  packageProblems,
  todoProblems,
  translationChangeProblems,
  translationProblems,
} from './versioning.mjs';

const TODAY = '2026-12-06';
const doc = (version, updated, rows) =>
  `# 文書\n\n| 項目 | 内容 |\n|---|---|\n| バージョン | ${version} |\n| 最終更新日 | ${updated} |\n\n本文。\n\n## 9. 変更履歴\n\n| バージョン | 日付 | 内容 |\n|---|---|---|\n` +
  rows.map(([v, d, s]) => `| ${v} | ${d} | ${s ?? `${v}の変更`} |`).join('\n') +
  '\n';
const GOOD = doc('0.2.0', '2026-12-06', [
  ['0.1.0', '2026-11-01'],
  ['0.1.1', '2026-11-02'],
  ['0.2.0', '2026-12-06'],
]);

describe('versioned documents', () => {
  it('accept a consistent document', () => {
    expect(documentProblems('a.md', GOOD, TODAY)).toEqual([]);
  });

  it('refuse a header that disagrees with the last history row', () => {
    expect(
      documentProblems('a.md', GOOD.replace('| バージョン | 0.2.0 |', '| バージョン | 0.1.1 |'), TODAY),
    ).toHaveLength(1);
    expect(
      documentProblems('a.md', GOOD.replace('| 最終更新日 | 2026-12-06 |', '| 最終更新日 | 2026-12-05 |'), TODAY),
    ).toHaveLength(1);
  });

  it('refuse rows out of order, dates going back, invalid and future dates', () => {
    const rows = (r) => documentProblems('a.md', doc(r.at(-1)[0], r.at(-1)[1], r), TODAY);
    expect(
      rows([
        ['0.2.0', '2026-11-01'],
        ['0.1.0', '2026-11-02'],
      ]),
    ).toHaveLength(1);
    expect(
      rows([
        ['0.1.0', '2026-11-01'],
        ['0.1.0', '2026-11-01'],
      ]),
    ).toHaveLength(1);
    expect(
      rows([
        ['0.1.0', '2026-11-02'],
        ['0.2.0', '2026-11-01'],
      ]),
    ).toHaveLength(1);
    expect(rows([['0.1.0', '2026-02-30']])).toHaveLength(1);
    expect(rows([['0.1.0', '2026-12-08']])).toHaveLength(1);
    expect(rows([['0.1.0', '2026-12-07']])).toEqual([]); // a day ahead: another time zone
  });

  it('compare versions numerically', () => {
    expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
  });
});

describe('changes since the base commit', () => {
  const next = doc('0.2.1', '2026-12-06', [
    ['0.1.0', '2026-11-01'],
    ['0.1.1', '2026-11-02'],
    ['0.2.0', '2026-12-06'],
    ['0.2.1', '2026-12-06'],
  ]);

  it('accept a change with a new version and an appended row, and no change at all', () => {
    expect(documentChangeProblems('a.md', GOOD, next.replace('本文。', '本文を直した。'))).toEqual([]);
    expect(documentChangeProblems('a.md', GOOD, GOOD)).toEqual([]);
    expect(documentChangeProblems('a.md', undefined, GOOD)).toEqual([]);
  });

  it('refuse a change without a new version (a record row added, a sentence edited)', () => {
    expect(documentChangeProblems('a.md', GOOD, GOOD.replace('本文。', '本文。\n\n| 2026-12-06 | 記録 |'))).toEqual([
      'a.md: changed since the base commit, but the version is still 0.2.0: raise it',
    ]);
  });

  it('refuse a rewritten or removed committed history row', () => {
    expect(
      documentChangeProblems(
        'a.md',
        GOOD,
        next.replace('| 0.2.0 | 2026-12-06 | 0.2.0の変更 |', '| 0.2.0 | 2026-12-06 | 書き換えた |'),
      ),
    ).toHaveLength(1);
    expect(
      documentChangeProblems('a.md', GOOD, next.replace('| 0.1.1 | 2026-11-02 | 0.1.1の変更 |\n', '')),
    ).toHaveLength(1);
  });
});

const translation = (version, date, rows) =>
  `# Doc — English translation\n\n| Item | Value |\n|---|---|\n| Translated from | [\`a.md\`](a.md) version ${version} (${date}) |\n\nText.\n\n## 9. Translation history\n\n| Date | Translated from | Notes |\n|---|---|---|\n` +
  rows.map(([d, v]) => `| ${d} | \`a.md\` ${v} | Followed ${v} |`).join('\n') +
  '\n';

describe('English translations', () => {
  const en = translation('0.2.0', '2026-12-06', [
    ['2026-11-01', '0.1.0'],
    ['2026-12-06', '0.2.0'],
  ]);

  it('accept a translation of the current version', () => {
    expect(translationProblems('a.en.md', en, GOOD, TODAY)).toEqual([]);
  });

  it('refuse a translation of an older version, a wrong date, or a missing history row', () => {
    expect(translationProblems('a.en.md', en, GOOD.replaceAll('0.2.0', '0.3.0'), TODAY).length).toBeGreaterThan(0);
    expect(
      translationProblems(
        'a.en.md',
        en.replace('version 0.2.0 (2026-12-06)', 'version 0.2.0 (2026-12-05)'),
        GOOD,
        TODAY,
      ),
    ).toHaveLength(1);
    const noRow = translation('0.2.0', '2026-12-06', [['2026-11-01', '0.1.0']]);
    expect(translationProblems('a.en.md', noRow, GOOD, TODAY)).toHaveLength(1);
  });

  it('refuse a changed translation without a new translation-history row, or with a rewritten one', () => {
    expect(translationChangeProblems('a.en.md', en, en.replace('Text.', 'Better text.'))).toHaveLength(1);
    const added = translation('0.2.0', '2026-12-06', [
      ['2026-11-01', '0.1.0'],
      ['2026-12-06', '0.2.0'],
      ['2026-12-06', '0.2.0'],
    ]);
    expect(translationChangeProblems('a.en.md', en, added)).toEqual([]);
    expect(translationChangeProblems('a.en.md', en, added.replace('| Followed 0.1.0 |', '| Rewritten |'))).toHaveLength(
      1,
    );
  });
});

const row = (id, state, priority, created, updated, title = `${id}の題`) =>
  `| ${id} | ${title} | ${state} | ${priority} | ${created} | ${updated} | 概要 | 関連 |`;
const todo = (active, held, index) =>
  `# ToDo\n\n## 進行中・未着手\n\n| ID | タイトル | 状態 | 優先度 | 起票日 | 更新日 | 概要 | 関連 |\n|---|---|---|---|---|---|---|---|\n${active.join('\n')}\n\n## 保留\n\n| ID |\n|---|\n${held.join('\n')}\n\n## 完了\n\n| ID | タイトル | 優先度 | 完了日 | 詳細 |\n|---|---|---|---|---|\n${index.join('\n')}\n\n## 中止\n\n（なし）\n`;
const ARCHIVE = { '2026-12.md': `# 完了\n\n${row('TODO-003', '完了', '中', '2026-11-01', '2026-12-01')}\n` };
const INDEX = ['| TODO-003 | TODO-003の題 | 中 | 2026-12-01 | [2026-12](archive/2026-12.md) |'];

describe('todo/', () => {
  const active = [
    row('TODO-002', '進行中', '高', '2026-11-01', '2026-12-01'),
    row('TODO-004', '未着手', '高', '2026-11-01', '2026-12-01'),
    row('TODO-001', '未着手', '中', '2026-11-01', '2026-12-01'),
  ];
  const held = [row('TODO-005', '保留', '低', '2026-11-01', '2026-12-01')];

  it('accept a consistent TODO.md and archive', () => {
    expect(todoProblems(todo(active, held, INDEX), ARCHIVE, TODAY)).toEqual([]);
  });

  it('refuse rows out of order, in the wrong section, duplicated, or with bad dates', () => {
    expect(todoProblems(todo([active[1], active[0], active[2]], held, INDEX), ARCHIVE, TODAY)).toHaveLength(1);
    expect(
      todoProblems(
        todo([...active, row('TODO-006', '保留', '低', '2026-11-01', '2026-12-01')], held, INDEX),
        ARCHIVE,
        TODAY,
      ),
    ).toHaveLength(1);
    expect(todoProblems(todo(active, [...held, active[2]], INDEX), ARCHIVE, TODAY).join()).toContain('appears in');
    expect(
      todoProblems(todo([row('TODO-002', '進行中', '高', '2026-12-02', '2026-12-01')], [], INDEX), ARCHIVE, TODAY),
    ).toHaveLength(1);
  });

  it('refuse a missing or mismatched index entry, and a section link to an archived task', () => {
    expect(todoProblems(todo(active, held, []), ARCHIVE, TODAY)).toHaveLength(1);
    expect(todoProblems(todo(active, held, [INDEX[0].replace('| 中 |', '| 高 |')]), ARCHIVE, TODAY)).toHaveLength(1);
    const linked = todo(active, held, INDEX).replace('概要', '[TODO-003](#進行中未着手)を参照');
    expect(todoProblems(linked, ARCHIVE, TODAY)).toHaveLength(1);
  });

  it('refuse an archived row that was rewritten, but allow new rows on top', () => {
    const before = ARCHIVE['2026-12.md'];
    const onTop = before.replace(
      '# 完了\n\n',
      `# 完了\n\n${row('TODO-007', '完了', '低', '2026-11-01', '2026-12-05')}\n`,
    );
    expect(archiveChangeProblems('x', before, onTop)).toEqual([]);
    expect(archiveChangeProblems('x', before, before.replace('概要', '書き換えた概要'))).toHaveLength(1);
  });
});

describe('package versions', () => {
  it('must all be the same', () => {
    const lock = { version: '0.1.0', packages: { '': { version: '0.1.0' } } };
    expect(packageProblems({ version: '0.1.0' }, lock, { version: '0.1.0' })).toEqual([]);
    expect(packageProblems({ version: '0.1.0' }, lock, { version: '0.1.1' })).toHaveLength(1);
  });
});

describe('doc:bump', () => {
  it('raises the version, the date and appends one row, which then passes the checks', () => {
    const { text, version } = bumpDocument(GOOD, 'patch', '2026-12-07', '本文を直した');
    expect(version).toBe('0.2.1');
    expect(documentProblems('a.md', text, '2026-12-07')).toEqual([]);
    expect(documentChangeProblems('a.md', GOOD, text)).toEqual([]);
    expect(bumpDocument(GOOD, 'minor', TODAY, 'x').version).toBe('0.3.0');
    expect(bumpDocument(GOOD, 'major', TODAY, 'x').version).toBe('1.0.0');
    expect(() => bumpDocument(GOOD, 'patch', TODAY, 'a | b')).toThrow();
  });
});

describe('todo/ rules without other tests', () => {
  const ok = (text, archives = ARCHIVE) => todoProblems(text, archives, TODAY);
  const base = [row('TODO-002', '進行中', '高', '2026-11-01', '2026-12-01')];

  it('refuse an archived row in the wrong month or state, and a wrong index link', () => {
    const wrongMonth = { '2026-11.md': ARCHIVE['2026-12.md'] };
    expect(ok(todo(base, [], [INDEX[0].replace('2026-12.md', '2026-11.md')]), wrongMonth).join()).toContain(
      'not in 2026-11',
    );
    const active = { '2026-12.md': ARCHIVE['2026-12.md'].replace('| 完了 |', '| 進行中 |') };
    expect(ok(todo(base, [], INDEX), active).join()).toContain('is 進行中');
    expect(ok(todo(base, [], [INDEX[0].replace('archive/2026-12.md', 'archive/2026-10.md')])).join()).toContain(
      'wrong archive file',
    );
  });

  it('refuse a future update and a 保留 row in another state', () => {
    expect(ok(todo([row('TODO-002', '進行中', '高', '2026-11-01', '2026-12-09')], [], INDEX))).toHaveLength(1);
    expect(ok(todo(base, [row('TODO-005', '未着手', '低', '2026-11-01', '2026-12-01')], INDEX)).join()).toContain(
      'sits in 保留',
    );
  });
});

describe('changes that would leave the checks', () => {
  it('refuse removing the version header', () => {
    expect(documentChangeProblems('a.md', GOOD, '# a\n\n本文。\n').join()).toContain('header was removed');
  });

  it('check IDs past TODO-999 and links to archive files', () => {
    const big = [
      row('TODO-1000', '進行中', '高', '2026-11-01', '2026-12-01'),
      row('TODO-1000', '未着手', '高', '2026-11-01', '2026-12-01'),
    ];
    expect(todoProblems(todo(big, [], INDEX), ARCHIVE, TODAY).join()).toContain('TODO-1000');
    const base = [row('TODO-002', '進行中', '高', '2026-11-01', '2026-12-01')];
    expect(todoProblems(`${todo(base, [], INDEX)}\n[TODO-002](archive/2026-12.md)\n`, ARCHIVE, TODAY).join()).toContain(
      'not archived',
    );
    expect(todoProblems(`${todo(base, [], INDEX)}\n[TODO-003](archive/2026-12.md)\n`, ARCHIVE, TODAY)).toEqual([]);
  });
});
