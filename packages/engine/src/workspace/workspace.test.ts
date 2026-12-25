import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentEventListener, AgentSession } from '../agents/types.ts';
import { EngineHost } from '../host/engine-host.ts';
import { git, runGit } from '../store/git.ts';
import { inspectFolder, validateProjectName } from './new-project.ts';
import { INBOX_ID, normalizeRepoUrl, projectIdFor, Workspace } from './workspace.ts';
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
      ['project', 'my-app'],
    ]);
    expect(list[1]?.path).toBe(app);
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
    expect((await ws.list())[1]).toMatchObject({ name: 'old-name', pathMissing: true });

    const again = await ws.addFolder(moved);
    expect(again).toMatchObject({ added: false, renamed: true, listing: { id: first.listing.id, name: 'new-name' } });
    expect((await ws.list())[1]).toMatchObject({ name: 'new-name', path: moved });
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
    const repo = path.join(parent, 'color-swatch');
    expect(project).toMatchObject({ name: 'color-swatch', kind: 'project', path: repo });
    expect(existsSync(path.join(repo, 'README.md'))).toBe(true);
    expect((await host.listProjects()).map((p) => p.name)).toEqual(['アイデア', 'color-swatch']);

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
