import { describe, expect, it } from 'vitest';
import { parseDiff } from './diff.ts';

describe('parseDiff', () => {
  it('見出しを除き、追加・削除・前後の行に行番号を付ける', () => {
    const diff = [
      'diff --git a/a.txt b/a.txt',
      'index 1..2 100644',
      '--- a/a.txt',
      '+++ b/a.txt',
      '@@ -1,2 +1,2 @@',
      ' one',
      '-two',
      '+2',
      '\\ No newline at end of file',
      '',
    ].join('\n');
    expect(parseDiff(diff)).toEqual([
      { kind: 'hunk', text: '@@ -1,2 +1,2 @@' },
      { kind: 'ctx', text: 'one', oldNo: 1, newNo: 1 },
      { kind: 'del', text: 'two', oldNo: 2 },
      { kind: 'add', text: '2', newNo: 2 },
      { kind: 'note', text: '（ファイルの末尾に改行がありません）' },
    ]);
  });

  it('バイナリはお知らせにする', () => {
    expect(parseDiff('diff --git a/x.png b/x.png\nBinary files /dev/null and b/x.png differ\n')).toEqual([
      { kind: 'note', text: 'バイナリファイルのため、差分は表示しません' },
    ]);
  });
});
