import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { git, runGit } from './git.ts';
import { STATE_BRANCH, StateStore } from './state-store.ts';

// 一時フォルダに「GitHub の代わりの bare リポジトリ」と「端末 A・B の clone」を作って試す
let root = '';
let remote = '';
let deviceA = '';
let deviceB = '';
const envBackup: Record<string, string | undefined> = {};

const IDENTITY = {
  GIT_AUTHOR_NAME: 'Iolite Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Iolite Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
};

beforeAll(async () => {
  for (const [k, v] of Object.entries(IDENTITY)) {
    envBackup[k] = process.env[k];
    process.env[k] = v;
  }
  root = mkdtempSync(path.join(tmpdir(), 'iolite-state-'));
  remote = path.join(root, 'remote.git');
  deviceA = path.join(root, 'a');
  deviceB = path.join(root, 'b');

  await git(root, ['init', '-q', '--bare', '-b', 'main', remote]);
  await git(root, ['clone', '-q', remote, deviceA]);
  writeFileSync(path.join(deviceA, 'README.md'), '# app\n');
  await git(deviceA, ['add', '.']);
  await git(deviceA, ['commit', '-q', '-m', 'init']);
  await git(deviceA, ['push', '-q', 'origin', 'main']);
  await git(root, ['clone', '-q', remote, deviceB]);
}, 30_000);

afterAll(() => {
  for (const [k, v] of Object.entries(envBackup)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(root, { recursive: true, force: true });
});

describe('StateStore', () => {
  it('state ブランチを孤立ブランチとして作り、.git の中に取り出す', async () => {
    const store = await StateStore.open({ repoPath: deviceA });
    expect(store.worktreePath.startsWith(path.join(deviceA, '.git'))).toBe(true);
    // コードの履歴とつながっていない
    const base = await runGit(deviceA, ['merge-base', 'main', STATE_BRANCH]);
    expect(base.exitCode).not.toBe(0);
    // 作業フォルダには何も増えない
    expect(await git(deviceA, ['status', '--porcelain'])).toBe('');
    // 二度目に開いても同じ場所
    const again = await StateStore.open({ repoPath: deviceA });
    expect(again.worktreePath).toBe(store.worktreePath);
  });

  it('書き込みは伏せ字を通り、読み戻せる', async () => {
    const store = await StateStore.open({ repoPath: deviceA, knownSecrets: ['my-env-secret-value'] });
    const key = `sk-ant-api03-${'x'.repeat(30)}`;
    expect(await store.write('project.md', `# 目的\nキー ${key}\n`)).toBe(1);
    expect(await store.read('project.md')).toBe('# 目的\nキー [伏せ字:Anthropic]\n');

    await store.writeJson('threads/t1/meta.json', { title: 'テスト', token: 'my-env-secret-value' });
    expect(await store.readJson('threads/t1/meta.json')).toEqual({ title: 'テスト', token: '[伏せ字:.env]' });

    await store.appendJsonl('threads/t1/log.jsonl', { role: 'user', text: 'こんにちは' });
    await store.appendJsonl('threads/t1/log.jsonl', { role: 'assistant', text: key });
    expect(await store.read('threads/t1/log.jsonl')).toBe(
      '{"role":"user","text":"こんにちは"}\n{"role":"assistant","text":"[伏せ字:Anthropic]"}\n',
    );

    expect(await store.list('threads')).toEqual(['t1']);
    expect(await store.list('nothing')).toEqual([]);
    expect(await store.read('missing.md')).toBeUndefined();
  });

  it('.iolite の外には読み書きできない', async () => {
    const store = await StateStore.open({ repoPath: deviceA });
    await expect(store.write('../escape.txt', 'x')).rejects.toThrow('セーブデータの外');
    await expect(store.read('../../config')).rejects.toThrow('セーブデータの外');
    await expect(store.write('', 'x')).rejects.toThrow('セーブデータの外');
  });

  it('commit・push すると、別の端末で開いたときに続きが読める', async () => {
    const a = await StateStore.open({ repoPath: deviceA });
    expect(await a.save('スレッド t1 を保存')).toEqual({ committed: true, push: 'pushed' });
    // 変更がなければコミットしない
    expect(await a.save('変更なし')).toEqual({ committed: false, push: 'up-to-date' });

    const b = await StateStore.open({ repoPath: deviceB });
    expect(await b.read('project.md')).toContain('# 目的');
    // main ブランチには何も入っていない
    expect(await git(deviceB, ['ls-tree', '--name-only', 'origin/main'])).toBe('README.md');
  });

  it('先を越されていたら取り込んでから送り直す', async () => {
    const a = await StateStore.open({ repoPath: deviceA });
    const b = await StateStore.open({ repoPath: deviceB });

    await a.write('threads/from-a/summary.md', 'A で書いた');
    await a.save('A の保存');

    await b.write('threads/from-b/summary.md', 'B で書いた');
    expect(await b.save('B の保存')).toEqual({ committed: true, push: 'pushed' });

    expect(await a.pull()).toBe('updated');
    expect(await a.list('threads')).toEqual(['from-a', 'from-b', 't1']);
  });

  it('リモートがなければ push・pull はしない', async () => {
    const local = path.join(root, 'local-only');
    await git(root, ['init', '-q', '-b', 'main', local]);
    const store = await StateStore.open({ repoPath: local });
    await store.write('project.md', 'ローカルだけ');
    expect(await store.save('保存')).toEqual({ committed: true, push: 'no-remote' });
    expect(await store.pull()).toBe('no-remote');
  });

  it('フォルダの名前を変えても、隣の worktree の記録を消さずに開き直せる', async () => {
    const before = path.join(root, 'rename-before');
    const sibling = path.join(root, 'rename-before-main');
    await git(root, ['init', '-q', '-b', 'main', before]);
    writeFileSync(path.join(before, 'a.txt'), '1\n');
    await git(before, ['add', '-A']);
    await git(before, ['commit', '-q', '-m', 'first']);
    await git(before, ['branch', 'release']);
    await git(before, ['worktree', 'add', '-q', sibling, 'release']);
    const store = await StateStore.open({ repoPath: before });
    await store.write('project.md', '保存済み');
    await store.save('保存');
    await store.write('draft.md', 'まだコミットしていない');

    // 本体と隣の worktree の名前を変える
    const after = path.join(root, 'rename-after');
    const siblingAfter = path.join(root, 'rename-after-main');
    renameSync(before, after);
    renameSync(sibling, siblingAfter);
    const reopened = await StateStore.open({ repoPath: after });
    expect(await reopened.read('project.md')).toBe('保存済み');
    expect(await reopened.read('draft.md')).toBe('まだコミットしていない');
    // 隣の worktree の記録は残っている（git worktree repair で付け直せる）
    await git(after, ['worktree', 'repair', siblingAfter]);
    expect((await git(siblingAfter, ['symbolic-ref', '--short', 'HEAD'])).trim()).toBe('release');
  });

  it('worktree の記録が失われていても、中身を残して取り出し直す', async () => {
    const repo = path.join(root, 'lost');
    await git(root, ['init', '-q', '-b', 'main', repo]);
    const store = await StateStore.open({ repoPath: repo });
    await store.write('project.md', '保存済み');
    await store.save('保存');
    await store.write('draft.md', 'まだコミットしていない');
    rmSync(path.join(repo, '.git', 'worktrees'), { recursive: true, force: true });

    const reopened = await StateStore.open({ repoPath: repo });
    expect(await reopened.read('project.md')).toBe('保存済み');
    expect(await reopened.read('draft.md')).toBe('まだコミットしていない');
    expect((await git(reopened.worktreePath, ['symbolic-ref', '--short', 'HEAD'])).trim()).toBe(STATE_BRANCH);
  });
});
