import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, readlink, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EngineHost } from '../host/engine-host.ts';
import { git } from '../store/git.ts';
import { checkNewBase, copyFolders, mapPath, planRelocation, relinkOutside } from './relocate.ts';
import { readLocalFolders, TASKS_ID, writeLocalFolders } from './workspace.ts';

let root: string;
beforeAll(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'iolite-relocate-')));
});
afterAll(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));

const repo = async (dir: string) => {
  await mkdir(dir, { recursive: true });
  await git(dir, ['init', '-q', '-b', 'main']);
  await writeFile(path.join(dir, 'a.txt'), 'a');
  await git(dir, ['add', '-A']);
  await git(dir, ['commit', '-q', '-m', '最初']);
};
const worktrees = async (dir: string) =>
  (await git(dir, ['worktree', 'list', '--porcelain'])).split(/\r?\n/).filter((l) => l.startsWith('worktree ')).map((l) => path.resolve(l.slice(9)));

/** 前のフォルダ一式：セーブデータ・プロジェクト（中・隣・外の worktree つき）・タスク */
async function makeBase(name: string) {
  const base = path.join(root, name, 'old');
  const home = path.join(base, 'iolite-home');
  const app = path.join(base, 'app');
  const outside = path.join(root, name, 'outside');
  await repo(home);
  await repo(app);
  await git(app, ['worktree', 'add', '-q', path.join(app, '.git', 'iolite', 'state'), '-b', 'iolite/state']);
  await git(app, ['worktree', 'add', '-q', path.join(base, 'app-next'), '-b', 'next']);
  await git(app, ['worktree', 'add', '-q', outside, '-b', 'out']);
  // コミットしていない変更・無視されるファイル・ジャンクション
  await writeFile(path.join(app, '.env'), 'A=1');
  await mkdir(path.join(app, 'store', 'pkg'), { recursive: true });
  await writeFile(path.join(app, 'store', 'pkg', 'x.js'), 'x');
  await symlink(path.join(app, 'store', 'pkg'), path.join(app, 'link'), 'junction');
  await mkdir(path.join(base, 'タスク', '古いタスク'), { recursive: true });
  await writeFile(path.join(base, 'タスク', '古いタスク', 'memo.txt'), 'm');
  const next = path.join(root, name, 'new');
  const source = { base, homePath: home, projects: [{ id: 'p', name: 'app', path: app }] };
  return { base, home, app, outside, next, source };
}

describe('mapPath', () => {
  it('内側のフォルダを優先し、名前の途中が同じだけのものは移さない', () => {
    const at = (...p: string[]) => path.resolve(root, ...p);
    const moves = [
      { from: at('a'), to: at('x') },
      { from: at('a', 'b'), to: at('y') },
    ];
    expect(mapPath(at('a', 'b', 'c'), moves)).toBe(at('y', 'c'));
    expect(mapPath(at('a'), moves)).toBe(at('x'));
    expect(mapPath(at('ab'), moves)).toBeUndefined();
  });
});

describe('フォルダの移動', () => {
  it('全部写し、ジャンクションと worktree を新しい場所に付け替える。元のフォルダは変えない', async () => {
    const { base, app, outside, next, source } = await makeBase('all');
    const items = await planRelocation(source, next);
    expect(items.map((i) => [i.id, i.selected, i.blocked])).toEqual([
      ['home', true, undefined],
      ['tasks', true, undefined],
      ['p', true, undefined],
    ]);
    const moves = items.flatMap((i) => i.moves);
    const seen: string[] = [];
    await copyFolders(moves, { onProgress: (p) => seen.push(p.phase) });
    expect(new Set(seen)).toEqual(new Set(['copy', 'verify']));

    const moved = path.join(next, 'projects', 'app');
    expect((await readdir(next)).sort()).toEqual(['iolite-home', 'projects', 'tasks']);
    expect((await readdir(path.join(next, 'projects'))).sort()).toEqual(['app', 'app-next']);
    expect(await readFile(path.join(moved, '.env'), 'utf8')).toBe('A=1');
    expect(await readFile(path.join(next, 'tasks', '古いタスク', 'memo.txt'), 'utf8')).toBe('m');
    expect(path.resolve(await readlink(path.join(moved, 'link')))).toBe(path.join(moved, 'store', 'pkg'));

    // 元のほうは、まだそのまま使える
    expect(await worktrees(app)).toContain(path.join(base, 'app-next'));
    expect(path.resolve(await git(outside, ['rev-parse', '--git-common-dir']))).toBe(path.join(app, '.git'));

    // 元を片付けても、新しい場所だけで動く
    await relinkOutside(moves);
    await rename(base, `${base}-trash`);
    expect((await worktrees(moved)).sort()).toEqual(
      [moved, path.join(moved, '.git', 'iolite', 'state'), path.join(next, 'projects', 'app-next'), outside].sort(),
    );
    for (const dir of [path.join(next, 'projects', 'app-next'), path.join(moved, '.git', 'iolite', 'state'), outside]) {
      expect(await git(dir, ['status', '--porcelain'])).toBe('');
      expect(path.resolve(dir, await git(dir, ['rev-parse', '--git-common-dir']))).toBe(path.join(moved, '.git'));
    }
  });

  it('中止したら、写しかけを残さない', async () => {
    const { app, next, source } = await makeBase('abort');
    const moves = (await planRelocation(source, next)).flatMap((i) => i.moves);
    const abort = new AbortController();
    await expect(copyFolders(moves, { signal: abort.signal, onProgress: (p) => p.phase === 'verify' && abort.abort() })).rejects.toThrow('中止しました');
    expect(await readdir(path.join(next, 'projects'))).toEqual([]);
    expect(existsSync(path.join(next, 'iolite-home'))).toBe(false);
    expect(await git(app, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('main');
  });

  it('移せない場所と、ぶつかるものを断る', async () => {
    const { app, base, next, source } = await makeBase('blocked');
    expect(await checkNewBase(source, base)).toContain('同じ');
    expect(await checkNewBase(source, path.join(app, 'sub'))).toContain('中は選べません');
    expect(await checkNewBase(source, next)).toBeUndefined();
    await mkdir(path.join(next, 'projects', 'app'), { recursive: true });
    await writeFile(path.join(next, 'projects', 'app', 'keep.txt'), 'k');
    const items = await planRelocation({ ...source, appPath: path.join(source.homePath, 'app.exe') }, next);
    expect(items.find((i) => i.id === 'p')?.blocked).toContain('すでにあります');
    expect(items.find((i) => i.id === 'home')?.blocked).toContain('このアプリ');
    await expect(copyFolders([{ from: app, to: path.join(next, 'projects', 'app') }])).rejects.toThrow('同じ名前');
    expect(await readdir(path.join(next, 'projects', 'app'))).toEqual(['keep.txt']);
  });

  it('プロジェクトに追加するとき、写して使える。元のリポジトリの worktree の記録は持ち込まない', async () => {
    const { base, home, app } = await makeBase('copy');
    const place = path.join(root, 'copy', 'iolite');
    const localPathsFile = path.join(root, 'copy', 'local', 'paths.json');
    const host = new EngineHost({ mcpServer: { command: 'node', args: [] }, runtimeDir: path.join(root, 'copy', 'rt'), workspace: { homePath: home, localPathsFile, baseDir: place } });
    const added = await host.addProjectFolder(app, { copy: true });
    expect(added.path).toBe(path.join(place, 'projects', 'app'));
    expect(await worktrees(added.path!)).toEqual([added.path, path.join(added.path!, '.git', 'iolite', 'state')]);
    expect(await worktrees(app)).toHaveLength(4);
    expect(existsSync(path.join(base, 'app-next'))).toBe(true);
    expect((await readLocalFolders(localPathsFile)).moves).toEqual([{ from: app, to: added.path, copy: true }]);
    await host.shutdown();
  });

  it('移したあと、タスクは新しい場所のフォルダで続けられる', async () => {
    const { base, home, next, source } = await makeBase('task');
    const localPathsFile = path.join(root, 'task', 'local', 'paths.json');
    const open = (homePath: string) =>
      new EngineHost({ mcpServer: { command: 'node', args: [] }, runtimeDir: path.join(root, 'task', 'rt'), workspace: { homePath, localPathsFile } });
    const before = open(home);
    const tasks = await before.getProject(TASKS_ID);
    const t = await before.createThread(tasks);
    await before.setThreadFolder(tasks, t.id, path.join(base, 'タスク', '古いタスク'));
    await before.shutdown();

    const moves = (await planRelocation(source, next)).flatMap((i) => i.moves);
    await copyFolders(moves);
    await writeLocalFolders(localPathsFile, { ...(await readLocalFolders(localPathsFile)), moves });
    const after = open(path.join(next, 'iolite-home'));
    const row = (await after.listThreads(await after.getProject(TASKS_ID)))[0];
    expect(row?.folder?.path).toBe(path.join(next, 'tasks', '古いタスク'));
    expect(await after.taskFolder(t.id)).toMatchObject({ auto: true, path: path.join(next, 'tasks', '古いタスク') });
    await after.shutdown();
  });
});
