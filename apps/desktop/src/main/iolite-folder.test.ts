import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { git, readLocalFolders, writeLocalFolders } from '@iolite/engine';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { changeFolder, type FolderHooks, folderPlan } from './iolite-folder.ts';

let root: string;
beforeAll(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'iolite-folder-')));
});
afterAll(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));

async function setup(name: string, extra: Partial<FolderHooks> = {}) {
  const base = path.join(root, name, 'old');
  const homePath = path.join(base, 'iolite-home');
  const app = path.join(base, 'app');
  for (const dir of [homePath, app]) {
    await git(root, ['init', '-q', '-b', 'main', dir]);
    await git(dir, ['commit', '-q', '--allow-empty', '-m', '最初']);
  }
  await mkdir(path.join(base, 'tasks', 't'), { recursive: true });
  await writeFile(path.join(base, 'other.txt'), '関係ないファイル');
  const localPathsFile = path.join(root, name, 'paths.json');
  await writeLocalFolders(localPathsFile, { paths: { p: app }, moves: [] });
  const log: string[] = [];
  const hooks: FolderHooks = {
    source: async () => ({ base, homePath, projects: [{ id: 'p', name: 'app', path: app }] }),
    working: () => false,
    otherRunning: async () => undefined,
    stop: async () => void log.push('stop'),
    start: async () => void log.push('start'),
    save: (b, home) => void log.push(`save ${path.relative(root, b)} ${home ? path.basename(home) : '-'}`),
    localPathsFile,
    trash: (f) => rm(f, { recursive: true }),
    onProgress: () => undefined,
    ...extra,
  };
  return { base, homePath, app, next: path.join(root, name, 'new'), localPathsFile, log, hooks };
}

const signal = new AbortController().signal;

it('関連ファイルを移して切り替え、元のフォルダを片付ける。関係ないものは残す', async () => {
  const s = await setup('move');
  expect((await folderPlan(s.hooks, s.next)).items.map((i) => i.id)).toEqual(['home', 'tasks', 'p']);
  expect(await changeFolder(s.hooks, { base: s.next, items: ['home', 'tasks', 'p'] }, signal)).toEqual({ left: [] });
  expect(s.log).toEqual(['stop', `save ${path.join('move', 'new')} iolite-home`, 'start']);
  expect((await readLocalFolders(s.localPathsFile)).paths).toEqual({ p: path.join(s.next, 'projects', 'app') });
  expect([s.homePath, s.app, path.join(s.base, 'tasks')].map((d) => existsSync(d))).toEqual([false, false, false]);
  expect(existsSync(path.join(s.base, 'other.txt'))).toBe(true);
});

it('移さないなら、場所だけを変える', async () => {
  const s = await setup('keep', { otherRunning: async () => 'Iolite' });
  await changeFolder(s.hooks, { base: s.next, items: [] }, signal);
  expect(s.log).toEqual(['stop', `save ${path.join('keep', 'new')} -`, 'start']);
  expect(existsSync(s.app)).toBe(true);
  expect((await readLocalFolders(s.localPathsFile)).paths).toEqual({ p: s.app });
});

it('ごみ箱へ移せなかったフォルダを知らせる。作業中・もう1つの Iolite が開いているときは始めない', async () => {
  const items = ['p'];
  const s = await setup('left', { trash: () => Promise.reject(new Error('使用中')) });
  expect(await changeFolder(s.hooks, { base: s.next, items }, signal)).toEqual({ left: [s.app] });

  const busy = await setup('busy', { working: () => true });
  await expect(changeFolder(busy.hooks, { base: busy.next, items }, signal)).rejects.toThrow('作業中');
  const other = await setup('other', { otherRunning: async () => 'Iolite' });
  await expect(changeFolder(other.hooks, { base: other.next, items }, signal)).rejects.toThrow('Iolite が開いています');
  expect([...busy.log, ...other.log]).toEqual([]);
});

it('中止したら、設定を変えずに元の場所で続ける', async () => {
  const s = await setup('abort');
  const abort = new AbortController();
  const hooks = { ...s.hooks, onProgress: () => abort.abort() };
  await expect(changeFolder(hooks, { base: s.next, items: ['home', 'p'] }, abort.signal)).rejects.toThrow('中止しました');
  expect(s.log).toEqual(['stop', 'start']);
  expect(existsSync(s.app)).toBe(true);
  expect(existsSync(path.join(s.next, 'projects', 'app'))).toBe(false);
});
