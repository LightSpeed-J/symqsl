import { describe, expect, it } from 'vitest';
import {
  addNote,
  addTask,
  completeTask,
  dropTask,
  nextId,
  normalizeId,
  relinkForArchive,
  setState,
} from './todoEdit.mjs';
import { todoProblems } from './versioning.mjs';

const TODAY = '2026-12-06';
const row = (id, state, priority, updated = '2026-12-01') =>
  `| ${id} | ${id}の題 | ${state} | ${priority} | 2026-11-01 | ${updated} | 概要 | [文書](../docs/a.md) |`;
const TODO = [
  '# ToDoリスト',
  '',
  '[TODO-002](#進行中未着手)を見る。',
  '',
  '## 進行中・未着手',
  '',
  '| ID | タイトル | 状態 | 優先度 | 起票日 | 更新日 | 概要 | 関連 |',
  '|---|---|---|---|---|---|---|---|',
  row('TODO-002', '進行中', '高'),
  row('TODO-004', '未着手', '中'),
  '',
  '## 保留',
  '',
  '| ID | タイトル | 状態 | 優先度 | 起票日 | 更新日 | 概要 | 関連 |',
  '|---|---|---|---|---|---|---|---|',
  row('TODO-005', '保留', '低'),
  '',
  '## 完了',
  '',
  '| ID | タイトル | 優先度 | 完了日 | 詳細 |',
  '|---|---|---|---|---|',
  '| TODO-003 | TODO-003の題 | 中 | 2026-12-01 | [2026-12](archive/2026-12.md) |',
  '',
  '## 中止',
  '',
  '（なし）',
  '',
].join('\n');
const ARCHIVES = {
  '2026-12.md': `# 完了\n\n| ID | タイトル | 状態 | 優先度 | 起票日 | 更新日 | 概要 | 関連 |\n|---|---|---|---|---|---|---|---|\n${row('TODO-003', '完了', '中')}\n`,
};
const ids = (text) => [...text.matchAll(/^\| (TODO-\d+) \| [^|]+ \| [^|]+ \| /gm)].map((m) => m[1]);

describe('todo edits', () => {
  it('start from a clean fixture', () => {
    expect(todoProblems(TODO, ARCHIVES, TODAY)).toEqual([]);
    expect(normalizeId('82')).toBe('TODO-082');
    expect(normalizeId('TODO-1000')).toBe('TODO-1000');
    expect(() => normalizeId('x')).toThrow();
    expect(nextId(TODO, ARCHIVES)).toBe('TODO-006');
  });

  it('add a task in the documented order and refuse cell-breaking text', () => {
    const { text, id } = addTask(TODO, ARCHIVES, { priority: '高', title: '新', summary: '概要' }, TODAY);
    expect(id).toBe('TODO-006');
    expect(ids(text).slice(0, 3)).toEqual(['TODO-002', 'TODO-006', 'TODO-004']);
    expect(todoProblems(text, ARCHIVES, TODAY)).toEqual([]);
    expect(() => addTask(TODO, ARCHIVES, { priority: '高', title: 'a|b', summary: 'x' }, TODAY)).toThrow();
  });

  it('move tasks between states, add notes, drop', () => {
    const held = setState(TODO, 'TODO-004', '保留', TODAY, '待つ');
    expect(held).toContain('| TODO-004 | TODO-004の題 | 保留 | 中 | 2026-11-01 | 2026-12-06 | 概要 2026-12-06: 待つ |');
    const resumed = setState(held, 'TODO-005', '未着手', TODAY);
    const noted = addNote(resumed, 'TODO-002', 'メモ', TODAY);
    const dropped = dropTask(noted, 'TODO-005', TODAY, '不要');
    expect(dropped).not.toContain('（なし）');
    expect(todoProblems(dropped, ARCHIVES, TODAY)).toEqual([]);
  });

  it('complete a task: archive row on top with relinked links, index line, section links', () => {
    const result = completeTask(TODO, ARCHIVES, 'TODO-002', TODAY, '済み');
    expect(result.file).toBe('2026-12.md');
    expect(ids(result.archive)).toEqual(['TODO-002', 'TODO-003']);
    expect(result.archive).toContain('[文書](../../docs/a.md)');
    expect(result.todo).toContain('[TODO-002](archive/2026-12.md)を見る。');
    expect(todoProblems(result.todo, { '2026-12.md': result.archive }, TODAY)).toEqual([]);
    const next = completeTask(TODO, ARCHIVES, 'TODO-004', '2027-01-02');
    expect(next.archive).toContain('# 完了したタスク（2027年1月）');
  });

  it('relink only relative targets', () => {
    expect(relinkForArchive('[a](#x) [b](archive/2026-11.md) [c](README.md) [d](https://e.example/)')).toBe(
      '[a](../TODO.md#x) [b](2026-11.md) [c](../README.md) [d](https://e.example/)',
    );
  });
});

describe('todo edits never touch the 完了 index', () => {
  it('refuse notes and state changes for a finished task, and an empty note', () => {
    expect(() => addNote(TODO, 'TODO-003', 'x', TODAY)).toThrow(/archived/);
    expect(() => setState(TODO, 'TODO-003', '進行中', TODAY)).toThrow(/archived/);
    expect(() => addNote(TODO, 'TODO-002', undefined, TODAY)).toThrow();
  });

  it('the checker refuses a row with the wrong number of cells', () => {
    const broken = TODO.replace('[2026-12](archive/2026-12.md) |', '[2026-12](archive/2026-12.md) | x |');
    expect(todoProblems(broken, ARCHIVES, TODAY).join()).toContain('cells, not 5');
  });
});
