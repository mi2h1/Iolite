import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentEventListener, AgentSession } from '../agents/types.ts';
import { EngineHost } from '../host/engine-host.ts';
import { git, runGit } from '../store/git.ts';
import { inspectFolder, validateProjectName } from './new-project.ts';
import { INBOX_ID, normalizeRepoUrl, projectIdFor, TASKS_ID, Workspace } from './workspace.ts';
import { ensureWorktree, worktreePathFor } from './worktrees.ts';

const IDENTITY = {
  GIT_AUTHOR_NAME: 'Iolite Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Iolite Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
};
const envBackup: Record<string, string | undefined> = {};
let root = '';

beforeAll(() => {
  for (const [k, v] of Object.entries(IDENTITY)) {
    envBackup[k] = process.env[k];
    process.env[k] = v;
  }
  root = mkdtempSync(path.join(tmpdir(), 'iolite-ws-'));
});
afterAll(() => {
  for (const [k, v] of Object.entries(envBackup)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(root, { recursive: true, force: true });
});

async function makeRepo(name: string, remote?: string): Promise<string> {
  const dir = path.join(root, name);
  await git(root, ['init', '-q', '-b', 'main', dir]);
  writeFileSync(path.join(dir, 'README.md'), `# ${name}\n`);
  await git(dir, ['add', '.']);
  await git(dir, ['commit', '-q', '-m', 'init']);
  if (remote) await git(dir, ['remote', 'add', 'origin', remote]);
  return dir;
}

describe('リポジトリの URL と ID', () => {
  it('https・ssh・末尾の .git の違いをそろえ、同じ ID にする', () => {
    const urls = ['https://github.com/mi2h1/Sonolite.git', 'git@github.com:mi2h1/sonolite.git', 'https://user@github.com/mi2h1/sonolite/'];
    expect(new Set(urls.map(normalizeRepoUrl))).toEqual(new Set(['github.com/mi2h1/sonolite']));
    expect(new Set(urls.map((u) => projectIdFor(u, `/somewhere/${Math.random()}`))).size).toBe(1);
  });

  it('URL がなければパスから作る', () => {
    expect(projectIdFor(undefined, '/a/b')).not.toBe(projectIdFor(undefined, '/a/c'));
  });

  it('使えないプロジェクト名を断る', () => {
    expect(validateProjectName('my-app_2')).toBeUndefined();
    expect(validateProjectName('')).toBeDefined();
    expect(validateProjectName('日本語')).toBeDefined();
    expect(validateProjectName('.hidden')).toBeDefined();
  });
});

describe('Workspace', () => {
  it('フォルダを登録すると一覧に出て、2回目は増えない。フォルダの場所は端末ローカルに置く', async () => {
    const home = await makeRepo('home1');
    const localFile = path.join(root, 'local1.json');
    const ws = await Workspace.open({ homePath: home, localPathsFile: localFile });
    const app = await makeRepo('my-app', 'https://github.com/mi2h1/my-app.git');

    const first = await ws.addFolder(path.join(app));
    expect(first.added).toBe(true);
    expect((await ws.addFolder(app)).added).toBe(false);

    const list = await ws.list();
    expect(list.map((p) => [p.kind, p.name])).toEqual([
      ['inbox', 'アイデア'],
      ['task', 'タスク'],
      ['project', 'my-app'],
    ]);
    expect(list[2]?.path).toBe(app);
    // 共有の一覧（projects.json）にはパスを書かない
    expect(JSON.parse(readFileSync(path.join(home, 'projects.json'), 'utf8')).projects[0]).not.toHaveProperty('path');
    expect(JSON.parse(readFileSync(localFile, 'utf8')).paths[first.listing.id]).toBe(app);
  });

  it('名前を変えたフォルダを選び直すと、場所とプロジェクトの名前が変わる', async () => {
    const home = await makeRepo('home-rename');
    const ws = await Workspace.open({ homePath: home, localPathsFile: path.join(root, 'local-rename.json') });
    const app = await makeRepo('old-name', 'https://github.com/mi2h1/renamed.git');
    const first = await ws.addFolder(app);
    const moved = path.join(root, 'new-name');
    renameSync(app, moved);
    expect((await ws.list())[2]).toMatchObject({ name: 'old-name', pathMissing: true });

    const again = await ws.addFolder(moved);
    expect(again).toMatchObject({ added: false, renamed: true, listing: { id: first.listing.id, name: 'new-name' } });
    expect((await ws.list())[2]).toMatchObject({ name: 'new-name', path: moved });
  });

  it('git リポジトリでないフォルダは登録できない', async () => {
    const home = await makeRepo('home2');
    const ws = await Workspace.open({ homePath: home, localPathsFile: path.join(root, 'local2.json') });
    await expect(ws.addFolder(root)).rejects.toThrow('git リポジトリではありません');
    await expect(ws.addFolder(home)).rejects.toThrow('iolite-home');
  });
});

describe('ensureWorktree', () => {
  it('ブランチと隣のフォルダを作り、2回目は同じ場所を返す', async () => {
    const repo = await makeRepo('wt-app');
    const dir = await ensureWorktree(repo, 't-1');
    expect(dir).toBe(worktreePathFor(repo, 't-1'));
    expect(dir).toBe(path.join(root, 'wt-app.worktrees', 't-1'));
    expect((await git(dir, ['symbolic-ref', '--short', 'HEAD']))).toBe('iolite/t-1');
    expect(await ensureWorktree(repo, 't-1')).toBe(dir);
  });

  it('ほかの端末で push されたブランチから取り出す', async () => {
    const remote = path.join(root, 'wt-remote.git');
    await git(root, ['init', '-q', '--bare', '-b', 'main', remote]);
    const a = await makeRepo('wt-a', remote);
    await git(a, ['push', '-q', 'origin', 'main']);
    const dirA = await ensureWorktree(a, 't-2');
    writeFileSync(path.join(dirA, 'work.txt'), 'A で作業\n');
    await git(dirA, ['add', '.']);
    await git(dirA, ['commit', '-q', '-m', 'work']);
    await git(a, ['push', '-q', 'origin', 'iolite/t-2']);

    const b = path.join(root, 'wt-b');
    await git(root, ['clone', '-q', remote, b]);
    const dirB = await ensureWorktree(b, 't-2');
    expect(readFileSync(path.join(dirB, 'work.txt'), 'utf8')).toBe('A で作業\n');
  });

  it('コミットがないリポジトリでは作れない', async () => {
    const empty = path.join(root, 'wt-empty');
    await git(root, ['init', '-q', '-b', 'main', empty]);
    await expect(ensureWorktree(empty, 't-3')).rejects.toThrow('コミットがない');
  });
});

/** すぐ返事をする偽物のエージェント */
class EchoAgent implements AgentSession {
  readonly #listeners = new Set<AgentEventListener>();
  on(l: AgentEventListener) {
    this.#listeners.add(l);
    return () => this.#listeners.delete(l);
  }
  send() {
    queueMicrotask(() => {
      for (const l of [...this.#listeners]) l({ type: 'turn_completed', isError: false, resultText: '' });
    });
  }
  respondPermission() {}
  async interrupt() {}
  async close() {
    return 0;
  }
}

describe('アイデアから新しいプロジェクトを作る', () => {
  it('リポジトリを作って一覧に登録し、選んだブランチにして、スレッドを移す', async () => {
    const parent = path.join(root, 'workspace-parent');
    const home = path.join(parent, 'iolite-home');
    await git(root, ['init', '-q', '-b', 'main', home]);
    const host = new EngineHost({
      mcpServer: { command: 'node', args: [] },
      runtimeDir: path.join(root, 'runtime-inbox'),
      device: { id: 'dev', name: 'Windows' },
      workspace: { homePath: home, localPathsFile: path.join(root, 'local-inbox.json') },
      createAgent: () => new EchoAgent(),
    });

    const inbox = await host.getProject(INBOX_ID);
    const thread = await host.createThread(inbox);
    await host.send(inbox, thread.id, '色見本アプリを作りたい');
    expect((await host.listThreads(inbox)).map((t) => t.id)).toEqual([thread.id]);

    const { project, thread: moved } = await host.createProjectFromInbox(thread.id, {
      place: { kind: 'new', name: 'color-swatch' },
      branch: 'feature/first',
      github: false,
    });

    // アイデアの隣にリポジトリができ、一覧に登録されている
    const repo = path.join(parent, 'projects', 'color-swatch');
    expect(project).toMatchObject({ name: 'color-swatch', kind: 'project', path: repo });
    expect(existsSync(path.join(repo, 'README.md'))).toBe(true);
    expect((await host.listProjects()).map((p) => p.name)).toEqual(['アイデア', 'タスク', 'color-swatch']);

    // スレッドはアイデアから消え、プロジェクトのフォルダでそのまま作業する
    expect(await host.listThreads(inbox)).toEqual([]);
    expect(moved).toMatchObject({ id: thread.id, workBranch: 'feature/first' });
    expect(moved.branch).toBeUndefined();
    const ref = await host.getProject(project.id);
    expect((await host.loadHistory(ref, thread.id)).map((e) => e.role)).toEqual(['user']);
    const cwd = await host.threadCwd(ref, thread.id);
    expect(cwd).toBe(repo);
    expect((await runGit(cwd, ['symbolic-ref', '--short', 'HEAD'])).stdout.trim()).toBe('feature/first');

    // ワークスペースの変更はコミットされている
    expect(await git(home, ['log', '--oneline', '-1'])).toContain('移動');
    await host.shutdown();
  });

  it('既存のフォルダを使う：リポジトリでなければ初期化し、今あるファイルはコミットしない。切り替えられないときは何も移さない', async () => {
    const parent = path.join(root, 'existing-parent');
    const home = path.join(parent, 'iolite-home');
    await git(root, ['init', '-q', '-b', 'main', home]);
    const host = new EngineHost({
      mcpServer: { command: 'node', args: [] },
      runtimeDir: path.join(root, 'runtime-existing'),
      device: { id: 'dev', name: 'Windows' },
      workspace: { homePath: home, localPathsFile: path.join(root, 'local-existing.json') },
      createAgent: () => new EchoAgent(),
    });
    const inbox = await host.getProject(INBOX_ID);
    const idea = async () => {
      const t = await host.createThread(inbox);
      await host.send(inbox, t.id, '作りたい');
      return t.id;
    };

    const folder = path.join(parent, 'メモ');
    await mkdir(folder);
    await writeFile(path.join(folder, 'a.txt'), 'x');
    expect(await inspectFolder(folder)).toMatchObject({ isRepo: false, name: 'メモ' });
    const first = await host.createProjectFromInbox(await idea(), { place: { kind: 'existing', folder }, branch: 'main', github: false });
    expect(first.project).toMatchObject({ name: 'メモ', path: folder });
    expect(await git(folder, ['ls-files'])).toBe('');
    expect(await git(folder, ['status', '--porcelain'])).toContain('a.txt');

    // 2つめは、同じフォルダの新しいブランチで
    const second = await host.createProjectFromInbox(await idea(), { place: { kind: 'existing', folder }, branch: 'next', github: false });
    expect(second.project.id).toBe(first.project.id);
    expect(await inspectFolder(folder)).toMatchObject({ isRepo: true, current: 'next', branches: expect.arrayContaining(['main', 'next']) as string[] });

    await git(folder, ['add', '-A']);
    expect((await inspectFolder(folder)).dirty).toBe(true);
    const third = await idea();
    const fail = (branch: string, target = folder) =>
      expect(host.createProjectFromInbox(third, { place: { kind: 'existing', folder: target }, branch, github: false })).rejects;
    await fail('main').toThrow('コミットしていない変更');
    await fail('iolite/x').toThrow('iolite/');
    await fail('-x').toThrow('使えません');
    await mkdir(path.join(folder, 'sub'));
    await fail('main', path.join(folder, 'sub')).toThrow('別のリポジトリの中');
    expect((await host.listThreads(inbox)).map((t) => t.id)).toEqual([third]);
    await host.shutdown();
  });
});

describe('スレッドのないところから新しいプロジェクトを作る', () => {
  it('新しいフォルダに作る。リポジトリのないフォルダは、中のファイルに触れずに初期化する', async () => {
    const parent = path.join(root, 'create-direct');
    const home = path.join(parent, 'data');
    await git(root, ['init', '-q', '-b', 'main', home]);
    await git(home, ['commit', '-q', '--allow-empty', '-m', '最初']);
    const host = new EngineHost({
      mcpServer: { command: 'node', args: [] },
      runtimeDir: path.join(parent, 'rt'),
      workspace: { homePath: home, localPathsFile: path.join(parent, 'local.json') },
    });
    const made = await host.createProject({ place: { kind: 'new', name: 'fresh' }, branch: 'main', github: false });
    expect(made).toMatchObject({ name: 'fresh', path: path.join(parent, 'projects', 'fresh') });
    expect(await readFile(path.join(made.path!, 'README.md'), 'utf8')).toBe('# fresh\n');

    const folder = path.join(parent, '写真アプリ');
    await mkdir(folder);
    await writeFile(path.join(folder, 'memo.txt'), 'm');
    const used = await host.createProject({ place: { kind: 'existing', folder }, branch: 'dev', github: false, repoName: 'photo-app' });
    expect(used).toMatchObject({ name: '写真アプリ', path: folder });
    expect(await git(folder, ['symbolic-ref', '--short', 'HEAD'])).toBe('dev');
    expect(await git(folder, ['status', '--porcelain'])).toBe('?? memo.txt');

    // 作る前に断る
    await mkdir(path.join(parent, '日本語'));
    await expect(host.createProject({ place: { kind: 'existing', folder: path.join(parent, '日本語') }, branch: 'main', github: true })).rejects.toThrow('リポジトリ名');
    expect(existsSync(path.join(parent, '日本語', '.git'))).toBe(false);
    await expect(host.createProject({ place: { kind: 'existing', folder: home }, branch: 'main', github: false })).rejects.toThrow('セーブデータ');
    await host.shutdown();
  });
});

describe('タスク', () => {
  const setup = async (name: string) => {
    const parent = path.join(root, name);
    const home = path.join(parent, 'iolite-home');
    await git(root, ['init', '-q', '-b', 'main', home]);
    await git(home, ['commit', '-q', '--allow-empty', '-m', '最初']);
    const host = new EngineHost({
      mcpServer: { command: 'node', args: [] },
      runtimeDir: path.join(parent, 'runtime'),
      device: { id: 'dev', name: 'Windows' },
      workspace: { homePath: home, localPathsFile: path.join(parent, 'local', 'paths.json') },
      createAgent: () => new EchoAgent(),
    });
    return { parent, home, host, tasks: await host.getProject(TASKS_ID) };
  };

  it('この端末だけに保存し、フォルダを選ばなければ「タスク」の中に作る', async () => {
    const { parent, home, host, tasks } = await setup('task-auto');
    const t = await host.createThread(tasks);
    expect(await host.lockStatus(tasks, { wait: true })).toEqual({ state: 'disabled' });
    // 設定を変えただけ・見ただけでは、まだ作らない
    await host.setRunSettings(tasks, t.id, { effort: 'low' });
    expect(await host.listChanges(tasks, t.id)).toEqual([]);
    expect(existsSync(path.join(parent, 'tasks'))).toBe(false);

    await host.send(tasks, t.id, '画像/整理:したい');
    const [row] = await host.listThreads(tasks);
    expect(row?.run.effort).toBe('low');
    expect(path.dirname(row!.folder!.path)).toBe(path.join(parent, 'tasks'));
    expect(row!.folder!.name).toMatch(/^\d{4}-\d\d-\d\d_画像-整理-したい$/);
    expect(row!.folder!.isRepo).toBe(false);
    expect(row!.workBranch).toBeUndefined();

    await host.saveProject(tasks);
    await host.shutdown();
    // iolite-home には何も入らず、記録は端末ローカルに残る
    expect(await git(home, ['ls-files'])).not.toContain(t.id);
    expect(await git(home, ['status', '--porcelain'])).toBe('');
    expect(existsSync(path.join(parent, 'local', 'tasks', 'threads', t.id, 'log.jsonl'))).toBe(true);
  });

  it('名前とフォルダを決めて始められる', async () => {
    const { parent, home, host, tasks } = await setup('task-named');
    const made = await host.createTask({ name: '写真の整理' });
    expect(made).toMatchObject({ title: '写真の整理', folder: { path: path.join(parent, 'tasks', '写真の整理'), isRepo: false } });
    // 決めた名前は、最初の発言で変わらない
    await host.send(tasks, made.id, 'はじめて');
    expect((await host.listThreads(tasks))[0]?.title).toBe('写真の整理');

    await expect(host.createTask({ name: '写真の整理' })).rejects.toThrow('すでにあります');
    await expect(host.createTask({ name: 'a/../b' })).rejects.toThrow('使えません');
    await expect(host.createTask({ name: 'x', folder: home })).rejects.toThrow('セーブデータ');
    const used = await host.createTask({ name: '請求書 12/27', folder: parent });
    expect(used).toMatchObject({ title: '請求書 12/27', folder: { path: parent } });
    expect(await host.listThreads(tasks)).toHaveLength(2);
    await host.shutdown();
  });

  it('どのフォルダでも選べ、途中でリポジトリになったらブランチが出て、切り替えられる', async () => {
    const { parent, home, host, tasks } = await setup('task-folder');
    const folder = path.join(parent, '写真');
    await mkdir(folder);
    const t = await host.createThread(tasks);
    await expect(host.setThreadFolder(tasks, t.id, path.join(parent, 'ない'))).rejects.toThrow('見つかりません');
    await expect(host.setThreadFolder(tasks, t.id, home)).rejects.toThrow('セーブデータ');
    expect((await host.setThreadFolder(tasks, t.id, folder)).folder).toMatchObject({ path: folder, isRepo: false });
    expect(await host.listBranches(tasks, t.id)).toEqual({ branches: [] });

    await git(folder, ['init', '-q', '-b', 'main']);
    const before = (await host.listThreads(tasks))[0]!;
    expect(before).toMatchObject({ workBranch: 'main', folder: { isRepo: true } });
    await git(folder, ['commit', '-q', '--allow-empty', '-m', '最初']);
    await git(folder, ['branch', 'next']);
    expect(await host.listBranches(tasks, t.id)).toMatchObject({ current: 'main', branches: expect.arrayContaining(['main', 'next']) as string[] });
    expect((await host.setWorkBranch(tasks, t.id, 'next')).thread.workBranch).toBe('next');
    expect((await runGit(folder, ['symbolic-ref', '--short', 'HEAD'])).stdout.trim()).toBe('next');
    await writeFile(path.join(folder, 'a.txt'), 'x');
    expect(await host.listChanges(tasks, t.id)).toHaveLength(1);

    // フォルダがなくなったら、作り直さずに知らせる
    await rm(folder, { recursive: true, force: true });
    expect((await host.listThreads(tasks))[0]!.folder).toMatchObject({ missing: true });
    await host.shutdown();
  });

  it('プロジェクトにする：自動のフォルダのファイルは新しいフォルダに写し、まとめ用のフォルダは使わせない', async () => {
    const { parent, host, tasks } = await setup('task-project');
    const t = await host.createThread(tasks);
    await host.send(tasks, t.id, '集計');
    const auto = (await host.taskFolder(t.id))!;
    expect(auto).toMatchObject({ auto: true, isRepo: false });
    await writeFile(path.join(auto.path, 'out.csv'), '1');

    // 中に別のリポジトリがあるフォルダ
    await host.setThreadFolder(tasks, t.id, parent);
    expect(await host.taskFolder(t.id)).toMatchObject({ auto: false, containsRepos: true });
    await expect(host.createProjectFromInbox(t.id, { place: { kind: 'task' }, branch: 'main', github: false })).rejects.toThrow('中に別のリポジトリ');

    await host.setThreadFolder(tasks, t.id, auto.path);
    const { project, thread } = await host.createProjectFromInbox(t.id, { place: { kind: 'new', name: 'shukei' }, branch: 'main', github: false });
    expect(await readFile(path.join(project.path!, 'out.csv'), 'utf8')).toBe('1');
    expect(existsSync(path.join(auto.path, 'out.csv'))).toBe(true);
    expect(thread).toMatchObject({ id: t.id, workBranch: 'main' });
    expect(thread.folder).toBeUndefined();
    expect(await host.listThreads(tasks)).toEqual([]);

    // 自分で選んだフォルダは、そのままプロジェクトにできる
    const own = path.join(parent, 'own');
    await mkdir(own);
    const t2 = await host.createThread(tasks);
    await host.setThreadFolder(tasks, t2.id, own);
    const second = await host.createProjectFromInbox(t2.id, { place: { kind: 'task' }, branch: 'main', github: false });
    expect(second.project.path).toBe(own);
    await host.shutdown();
  });
});
