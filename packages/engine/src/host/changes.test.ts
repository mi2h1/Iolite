import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { git } from '../store/git.ts';
import { acceptChange, fileDiff, listChanges, parseStatus, revertChange } from './changes.ts';

const IDENTITY = {
  GIT_AUTHOR_NAME: 'Iolite Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Iolite Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
};
const envBackup: Record<string, string | undefined> = {};
let root = '';
let repo = '';
let n = 0;

beforeAll(() => {
  for (const [k, v] of Object.entries(IDENTITY)) {
    envBackup[k] = process.env[k];
    process.env[k] = v;
  }
  root = mkdtempSync(path.join(tmpdir(), 'iolite-changes-'));
});
afterAll(() => {
  for (const [k, v] of Object.entries(envBackup)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(root, { recursive: true, force: true });
});

beforeEach(async () => {
  repo = path.join(root, `repo${n++}`);
  await git(root, ['init', '-q', '-b', 'main', repo]);
  writeFileSync(path.join(repo, 'a.txt'), 'one\ntwo\n');
  writeFileSync(path.join(repo, 'b.txt'), 'bee\n');
  await git(repo, ['add', '.']);
  await git(repo, ['commit', '-q', '-m', 'init']);
});

const read = (f: string) => readFileSync(path.join(repo, f), 'utf8');

describe('parseStatus', () => {
  it('状態と名前の変更を読む', () => {
    const out = [' M a.txt', '?? new dir/c.txt', 'A  d.txt', 'R  e2.txt', 'e.txt', ' D f.txt', 'UU g.txt', ''].join('\0');
    expect(parseStatus(out)).toEqual([
      { path: 'a.txt', status: 'modified', staged: false },
      { path: 'new dir/c.txt', status: 'untracked', staged: false },
      { path: 'd.txt', status: 'added', staged: true },
      { path: 'e2.txt', from: 'e.txt', status: 'renamed', staged: true },
      { path: 'f.txt', status: 'deleted', staged: false },
      { path: 'g.txt', status: 'conflicted', staged: false },
    ]);
  });
});

describe('変更の一覧・差分・取り込み・戻す', () => {
  it('変更・新規・削除を一覧にし、差分を出す', async () => {
    writeFileSync(path.join(repo, 'a.txt'), 'one\n2\n');
    writeFileSync(path.join(repo, 'c.txt'), 'new\n');
    rmSync(path.join(repo, 'b.txt'));

    const changes = await listChanges(repo);
    expect(changes.map((c) => `${c.status}:${c.path}`).sort()).toEqual(['deleted:b.txt', 'modified:a.txt', 'untracked:c.txt']);
    // 足した行・消した行
    const byPath = Object.fromEntries(changes.map((c) => [c.path, [c.added, c.removed]]));
    expect(byPath).toEqual({ 'a.txt': [1, 1], 'b.txt': [0, 1], 'c.txt': [1, undefined] });

    const diff = await fileDiff(repo, 'a.txt');
    expect(diff).toContain('-two');
    expect(diff).toContain('+2');
    expect(await fileDiff(repo, 'c.txt')).toContain('+new');
    expect(await fileDiff(repo, 'b.txt')).toContain('-bee');
  });

  it('取り込むとステージ済みになる', async () => {
    writeFileSync(path.join(repo, 'a.txt'), 'changed\n');
    await acceptChange(repo, 'a.txt');
    expect(await listChanges(repo)).toEqual([{ path: 'a.txt', status: 'modified', staged: true, added: 1, removed: 2 }]);
  });

  it('戻すと最後のコミットの状態になり、新しいファイルは消える', async () => {
    writeFileSync(path.join(repo, 'a.txt'), 'changed\n');
    writeFileSync(path.join(repo, 'c.txt'), 'new\n');
    rmSync(path.join(repo, 'b.txt'));
    writeFileSync(path.join(repo, 'd.txt'), 'staged new\n');
    await git(repo, ['add', 'd.txt']);

    for (const f of ['a.txt', 'b.txt', 'c.txt', 'd.txt']) await revertChange(repo, f);

    expect(await listChanges(repo)).toEqual([]);
    expect(read('a.txt')).toBe('one\ntwo\n');
    expect(read('b.txt')).toBe('bee\n');
    expect(existsSync(path.join(repo, 'c.txt'))).toBe(false);
    expect(existsSync(path.join(repo, 'd.txt'))).toBe(false);
  });

  it('作業フォルダの外は扱わない', async () => {
    await expect(fileDiff(repo, '../x.txt')).rejects.toThrow('作業フォルダの外');
    await expect(revertChange(repo, '../../etc')).rejects.toThrow('作業フォルダの外');
  });
});
