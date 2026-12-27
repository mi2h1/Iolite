import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { git } from '../store/git.ts';
import { hasLocalHome, homePathIn, prepareWorkspace } from './setup.ts';

const IDENTITY = {
  GIT_AUTHOR_NAME: 'Iolite Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Iolite Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
};
const backup: Record<string, string | undefined> = {};
const root = mkdtempSync(path.join(tmpdir(), 'iolite-setup-'));

beforeAll(() => {
  for (const [k, v] of Object.entries(IDENTITY)) {
    backup[k] = process.env[k];
    process.env[k] = v;
  }
});
afterAll(() => {
  for (const [k, v] of Object.entries(backup)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(root, { recursive: true, force: true });
});

describe('作業フォルダの用意', () => {
  it('新しく作ると、作業フォルダの中に data のリポジトリができる。2回目は「あるものを使う」', async () => {
    const base = path.join(root, 'Iolite');
    expect(hasLocalHome(base)).toBe(false);
    const home = await prepareWorkspace({ base, mode: 'create' });
    expect(home).toBe(path.join(base, 'data'));
    expect(home).toBe(homePathIn(base));
    expect(hasLocalHome(base)).toBe(true);
    await expect(prepareWorkspace({ base, mode: 'create' })).rejects.toThrow('すでに');
    await expect(prepareWorkspace({ base, mode: 'existing' })).resolves.toBe(home);
  });

  it('前の名前（iolite-home）のものはそのまま使い、別のリポジトリの data はセーブデータとみなさない', async () => {
    const old = path.join(root, 'old');
    await git(root, ['init', '-q', path.join(old, 'iolite-home')]);
    expect(await prepareWorkspace({ base: old, mode: 'existing' })).toBe(path.join(old, 'iolite-home'));

    const other = path.join(root, 'other');
    await git(root, ['init', '-q', path.join(other, 'data')]);
    expect(hasLocalHome(other)).toBe(false);
    await expect(prepareWorkspace({ base: other, mode: 'create' })).rejects.toThrow('すでに');
  });

  it('ないものを「使う」とはできない', async () => {
    await expect(prepareWorkspace({ base: path.join(root, 'none'), mode: 'existing' })).rejects.toThrow('見つかりません');
  });
});
