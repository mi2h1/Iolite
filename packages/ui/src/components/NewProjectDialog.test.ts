import { describe, expect, it } from 'vitest';
import type { FolderInfo } from '../client.ts';
import { branchNote, branchProblem, defaultPlace, suggestRepoName } from './NewProjectDialog.tsx';

const repo: FolderInfo = { path: '/r', name: 'r', isRepo: true, branches: ['main', 'dev'], current: 'main', dirty: false };

describe('アイデアをプロジェクトにするダイアログ', () => {
  it('そのブランチで何が起きるかを伝える', () => {
    expect(branchNote('main', undefined)).toBe('');
    expect(branchNote('dev', undefined)).toBe('main から新しく作成');
    expect(branchNote('main', repo)).toBe('フォルダのいまのブランチ');
    expect(branchNote('dev', repo)).toBe('フォルダをこのブランチに切り替え');
    expect(branchNote('new', repo)).toBe('main から新しく作成');
  });

  it('フォルダ名から、GitHub で使えるリポジトリ名を作る', () => {
    expect(suggestRepoName('my app')).toBe('my-app');
    expect(suggestRepoName('写真 viewer（仮）')).toBe('viewer');
    expect(suggestRepoName('日本語')).toBe('');
  });

  it('使えないブランチ名を断る', () => {
    for (const ok of ['main', 'feature/a-1', 'v1.2']) expect(branchProblem(ok)).toBeUndefined();
    for (const bad of ['-x', 'a..b', 'a/', '日本', 'iolite/x', 'x.lock', 'HEAD']) expect(branchProblem(bad)).toBeTruthy();
  });

  it('タスクは、専用のフォルダを自分で選んでいればそれを、なければ新しいフォルダを勧める', () => {
    const plain = { ...repo, isRepo: false };
    expect(defaultPlace(undefined)).toBe('new');
    expect(defaultPlace({ ...plain, auto: true })).toBe('new');
    expect(defaultPlace({ ...plain, auto: false })).toBe('task');
    expect(defaultPlace({ ...plain, auto: false, containsRepos: true })).toBe('new');
    expect(defaultPlace({ ...repo, auto: true })).toBe('task');
  });
});
