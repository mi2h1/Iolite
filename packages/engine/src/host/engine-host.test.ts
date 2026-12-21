import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentEventListener, AgentSession } from '../agents/types.ts';
import { git } from '../store/git.ts';
import { DEFAULT_THREAD_TITLE, EngineHost, type HostEvent, type ProjectRef } from './engine-host.ts';

/** すぐに決まった返事をする偽物のエージェント */
class EchoAgent implements AgentSession {
  readonly #listeners = new Set<AgentEventListener>();
  on(l: AgentEventListener) {
    this.#listeners.add(l);
    return () => this.#listeners.delete(l);
  }
  send(text: string) {
    queueMicrotask(() => {
      for (const l of [...this.#listeners]) {
        l({ type: 'assistant_text', text: `返事：${text.split('\n')[0]}` });
        l({ type: 'turn_completed', isError: false, resultText: '', contextUsage: { used: 10, size: 100, ratio: 0.1 } });
      }
    });
  }
  respondPermission() {}
  async interrupt() {}
  async close() {
    return 0;
  }
}

const IDENTITY = {
  GIT_AUTHOR_NAME: 'Iolite Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Iolite Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
};
const envBackup: Record<string, string | undefined> = {};
let root = '';
let project: ProjectRef;

beforeAll(async () => {
  for (const [k, v] of Object.entries(IDENTITY)) {
    envBackup[k] = process.env[k];
    process.env[k] = v;
  }
  root = mkdtempSync(path.join(tmpdir(), 'iolite-host-'));
  const repo = path.join(root, 'repo');
  await git(root, ['init', '-q', '-b', 'main', repo]);
  project = { id: 'p1', name: 'repo', path: repo };
});
afterAll(() => {
  for (const [k, v] of Object.entries(envBackup)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(root, { recursive: true, force: true });
});

describe('EngineHost', () => {
  it('スレッドを作り、最初の発言でタイトルを付け、返答中かどうかと一覧の更新を伝える', async () => {
    const host = new EngineHost({
      mcpServer: { command: 'node', args: [] },
      runtimeDir: path.join(root, 'runtime'),
      createAgent: () => new EchoAgent(),
    });
    const events: HostEvent[] = [];
    host.on((e) => events.push(e));

    const row = await host.createThread(project);
    expect(row.title).toBe(DEFAULT_THREAD_TITLE);

    await host.send(project, row.id, 'アプリの名前を考えたい\n詳しくは…');
    const types = events.map((e) => e.event.type);
    expect(types[0]).toBe('busy');
    expect(types).toContain('assistant_text');
    expect(types.at(-2)).toBe('thread_updated');
    expect(events.at(-1)?.event).toEqual({ type: 'busy', busy: false });
    expect(events.every((e) => e.projectId === 'p1' && e.threadId === row.id)).toBe(true);

    const [listed] = await host.listThreads(project);
    expect(listed).toMatchObject({ id: row.id, title: 'アプリの名前を考えたい', turns: 1 });
    expect(listed?.lastContext?.ratio).toBe(0.1);

    const history = await host.loadHistory(project, row.id);
    expect(history.map((e) => e.role)).toEqual(['user', 'assistant']);
    await host.closeAll();
  });

  it('スレッドの名前を変え（空は断る）、削除すると一覧から消える', async () => {
    const host = new EngineHost({
      mcpServer: { command: 'node', args: [] },
      runtimeDir: path.join(root, 'runtime'),
      createAgent: () => new EchoAgent(),
    });
    const row = await host.createThread(project);
    await host.send(project, row.id, '最初の発言');
    const renamed = await host.renameThread(project, row.id, '  新しい\n名前  ');
    expect(renamed.title).toBe('新しい 名前');
    await expect(host.renameThread(project, row.id, '   ')).rejects.toThrow('名前を入力');
    expect((await host.listThreads(project)).find((t) => t.id === row.id)?.title).toBe('新しい 名前');

    await host.deleteThread(project, row.id);
    expect((await host.listThreads(project)).some((t) => t.id === row.id)).toBe(false);
    await host.closeAll();
  });

  it('ロックを持っていない端末からは送れず、手放されたら再確認で取れる', async () => {
    // GitHub の代わりの bare リポジトリと、2台の clone
    const remote = path.join(root, 'remote.git');
    await git(root, ['init', '-q', '--bare', '-b', 'main', remote]);
    const a = path.join(root, 'dev-a');
    await git(root, ['clone', '-q', remote, a]);
    await git(a, ['commit', '-q', '--allow-empty', '-m', 'init']);
    await git(a, ['push', '-q', 'origin', 'main']);
    const b = path.join(root, 'dev-b');
    await git(root, ['clone', '-q', remote, b]);

    const make = (id: string, name: string) =>
      new EngineHost({
        mcpServer: { command: 'node', args: [] },
        runtimeDir: path.join(root, `runtime-${id}`),
        device: { id, name },
        createAgent: () => new EchoAgent(),
      });
    const hostA = make('dev-a', 'Windows');
    const hostB = make('dev-b', 'MacBook');
    const projA: ProjectRef = { id: 'p', name: 'app', path: a };
    const projB: ProjectRef = { id: 'p', name: 'app', path: b };

    // 開いた直後は確認中。確認が終わるとロックを持っている
    expect(await hostA.lockStatus(projA)).toMatchObject({ state: 'checking' });
    expect(await hostA.lockStatus(projA, { wait: true })).toMatchObject({ state: 'mine' });
    const row = await hostA.createThread(projA);
    await hostA.send(projA, row.id, 'こんにちは');
    await hostA.saveProject(projA);

    // B から見ると使用中。スレッドは読めるが、送れない
    const lockB = await hostB.lockStatus(projB, { wait: true });
    expect(lockB).toMatchObject({ state: 'other', stale: false, lock: { deviceName: 'Windows' } });
    expect((await hostB.listThreads(projB)).map((t) => t.title)).toEqual(['こんにちは']);
    const events: HostEvent[] = [];
    hostB.on((e) => events.push(e));
    await hostB.send(projB, row.id, '割り込み');
    expect(events.map((e) => e.event)).toContainEqual({ type: 'error', message: 'このプロジェクトは「Windows」で使用中です' });
    await expect(hostB.createThread(projB)).rejects.toThrow('使用中');

    // A が終了してロックを手放すと、B は再確認で取れる
    await hostA.shutdown();
    expect(await hostB.refreshLock(projB)).toMatchObject({ state: 'mine', lock: { deviceName: 'MacBook' } });
    await hostB.shutdown();
  });

  it('新しいスレッドはフォルダのブランチを作業ブランチにし、切り替えはコミットしていない変更があれば断る', async () => {
    const repo = path.join(root, 'branchy');
    await git(root, ['init', '-q', '-b', 'main', repo]);
    writeFileSync(path.join(repo, 'a.txt'), '1\n');
    await git(repo, ['add', '-A']);
    await git(repo, ['commit', '-q', '-m', 'first']);
    await git(repo, ['branch', 'feat/x']);
    const p2: ProjectRef = { id: 'p2', name: 'branchy', path: repo };
    const host = new EngineHost({
      mcpServer: { command: 'node', args: [] },
      runtimeDir: path.join(root, 'runtime'),
      createAgent: () => new EchoAgent(),
    });
    const row = await host.createThread(p2);
    expect(row.workBranch).toBe('main');

    await expect(host.switchBranch(p2, 'feat/x')).resolves.toBe('feat/x');
    expect(await host.currentBranch(p2)).toBe('feat/x');

    writeFileSync(path.join(repo, 'a.txt'), '2\n');
    await expect(host.switchBranch(p2, 'main')).rejects.toThrow('コミットしていない変更');
    await expect(host.switchBranch(p2, '--force')).rejects.toThrow('名前が正しくありません');
    await host.closeAll();
  });

  it('マージして作業ブランチが変わったら、同じ作業ブランチのほかのスレッドもマージ先へ移し、お知らせを付ける', async () => {
    const repo = path.join(root, 'merging');
    await git(root, ['init', '-q', '-b', 'main', repo]);
    writeFileSync(path.join(repo, 'a.txt'), '1\n');
    await git(repo, ['add', '-A']);
    await git(repo, ['commit', '-q', '-m', 'first']);
    await git(repo, ['switch', '-q', '-c', 'feat/y']);
    const p3: ProjectRef = { id: 'p3', name: 'merging', path: repo };
    const host = new EngineHost({
      mcpServer: { command: 'node', args: [] },
      runtimeDir: path.join(root, 'runtime'),
      createAgent: () => new EchoAgent(),
    });
    const a = await host.createThread(p3);
    const b = await host.createThread(p3);
    const other = await host.createThread(p3);
    expect([a.workBranch, b.workBranch]).toEqual(['feat/y', 'feat/y']);

    // feat/y で作業して main にマージした（Claude が行ったことにする）
    writeFileSync(path.join(repo, 'a.txt'), '2\n');
    await git(repo, ['commit', '-q', '-am', 'work']);
    await git(repo, ['switch', '-q', 'main']);
    await git(repo, ['merge', '-q', 'feat/y']);
    // まだマージしていないブランチで作業していたスレッドは移さない
    await git(repo, ['branch', 'feat/z', 'feat/y']);
    await git(repo, ['switch', '-q', 'feat/z']);
    writeFileSync(path.join(repo, 'b.txt'), '1\n');
    await git(repo, ['add', '-A']);
    await git(repo, ['commit', '-q', '-m', 'z']);
    await git(repo, ['switch', '-q', 'main']);
    await host.renameThread(p3, other.id, 'その他');

    await host.send(p3, a.id, 'マージして');
    const rows = await host.listThreads(p3);
    const row = (id: string) => rows.find((r) => r.id === id)!;
    expect(row(a.id).workBranch).toBe('main');
    expect(row(a.id).branchMoved).toBeUndefined();
    expect(row(b.id)).toMatchObject({ workBranch: 'main', branchMoved: { from: 'feat/y', to: 'main' } });
    // b が次に送ると、お知らせは消える
    await host.send(p3, b.id, '続き');
    expect((await host.listThreads(p3)).find((r) => r.id === b.id)?.branchMoved).toBeUndefined();
    await host.closeAll();
  });
});
