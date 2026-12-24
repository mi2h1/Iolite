import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AgentEventListener, AgentSession } from '../agents/types.ts';
import { git } from '../store/git.ts';
import { DEFAULT_THREAD_TITLE, EngineHost, type HostEvent, ORIENT_PROMPT, type ProjectRef } from './engine-host.ts';
import { type AgentLaunch, familySection } from '../threads/thread-session.ts';
import { ThreadStore } from '../threads/thread-store.ts';
import { StateStore } from '../store/state-store.ts';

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
  it('裏の作業のあとに自分から始まった返答も、「返答中」にして受け取る', async () => {
    class BackgroundAgent extends EchoAgent {
      readonly listeners = new Set<AgentEventListener>();
      override on(l: AgentEventListener) {
        this.listeners.add(l);
        const off = super.on(l);
        return () => {
          off();
          return this.listeners.delete(l);
        };
      }
      push(e: Parameters<AgentEventListener>[0]) {
        for (const l of [...this.listeners]) l(e);
      }
    }
    const agent = new BackgroundAgent();
    const host = new EngineHost({ mcpServer: { command: 'node', args: [] }, runtimeDir: path.join(root, 'runtime'), createAgent: () => agent });
    const row = await host.createThread(project);
    await host.send(project, row.id, '始めて');
    const events: HostEvent['event'][] = [];
    const idle = new Promise<void>((resolve) =>
      host.on((e) => {
        events.push(e.event);
        if (e.event.type === 'busy' && !e.event.busy) resolve();
      }),
    );
    agent.push({ type: 'background_tasks', tasks: [{ id: 'b', description: 'テスト' }] });
    agent.push({ type: 'background_tasks', tasks: [] });
    agent.push({ type: 'session_started', sessionId: 's', model: '', cwd: '' });
    agent.push({ type: 'assistant_text', text: '終わりました' });
    agent.push({ type: 'turn_completed', isError: false, resultText: '' });
    await idle;
    const types = events.map((e) => e.type);
    expect(types.slice(0, 3)).toEqual(['background_tasks', 'background_tasks', 'busy']);
    expect(events).toContainEqual({ type: 'assistant_text', text: '終わりました' });
    expect((await host.loadHistory(project, row.id)).map((e) => e.role)).toEqual(['user', 'assistant', 'assistant']);
    await host.closeAll();
  });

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

  it('アーカイブすると一覧で分かり、送ると戻る', async () => {
    const host = new EngineHost({
      mcpServer: { command: 'node', args: [] },
      runtimeDir: path.join(root, 'runtime'),
      createAgent: () => new EchoAgent(),
    });
    const row = await host.createThread(project);
    await host.send(project, row.id, 'アーカイブする前');
    expect((await host.archiveThread(project, row.id, true)).status).toBe('closed');
    expect((await host.listThreads(project)).find((t) => t.id === row.id)?.status).toBe('closed');
    await host.send(project, row.id, '続き');
    expect((await host.listThreads(project)).find((t) => t.id === row.id)?.status).toBe('active');
    await host.archiveThread(project, row.id, true);
    expect((await host.archiveThread(project, row.id, false)).status).toBe('active');
    await host.closeAll();
  });

  it('ほかのスレッドを一覧し、読み、質問して答えを受け取れる', async () => {
    const host = new EngineHost({
      mcpServer: { command: 'node', args: [] },
      runtimeDir: path.join(root, 'runtime'),
      createAgent: () => new EchoAgent(),
    });
    const a = await host.createThread(project);
    const b = await host.createThread(project);
    await host.send(project, b.id, '麻雀の集計を作る');
    expect((await host.listAllThreads()).map((t) => t.id)).toEqual(expect.arrayContaining([a.id, b.id]));
    expect(await host.readThread(b.id)).toContain('麻雀の集計を作る');

    const events: HostEvent[] = [];
    host.on((e) => events.push(e));
    const answer = await host.askThread(a.id, b.id, 'いまどこまで進んだ？');
    // 偽物のエージェントは、届いた文の1行目をそのまま返す
    expect(answer).toContain('からの質問】');
    expect(events.some((e) => e.threadId === b.id && e.event.type === 'external_message')).toBe(true);
    await expect(host.askThread(a.id, a.id, '自分')).rejects.toThrow('自分のスレッド');
    await host.closeAll();
  });

  it('スレッドに親を付けられ、輪になる親は断り、引き継ぎに親子が書かれる', async () => {
    const host = new EngineHost({
      mcpServer: { command: 'node', args: [] },
      runtimeDir: path.join(root, 'runtime'),
      createAgent: () => new EchoAgent(),
    });
    const parent = await host.createThread(project);
    const child = await host.createThread(project);
    expect((await host.setThreadParent(project, child.id, parent.id)).parentId).toBe(parent.id);
    await expect(host.setThreadParent(project, parent.id, child.id)).rejects.toThrow('輪になる');
    await expect(host.setThreadParent(project, child.id, child.id)).rejects.toThrow('自分を親');

    const rt = new ThreadStore(await StateStore.open({ repoPath: project.path }));
    const childText = await familySection(rt, (await rt.meta(child.id))!);
    expect(childText).toContain(`親：`);
    expect(await familySection(rt, (await rt.meta(parent.id))!)).toContain('子：');

    expect((await host.setThreadParent(project, child.id)).parentId).toBeUndefined();
    expect(await familySection(rt, (await rt.meta(child.id))!)).toBe('');
    await host.closeAll();
  });

  it('エージェントを切り替える：会話がなければそのまま、あれば要約を引き継いだ新しいスレッドを作る', async () => {
    const launched: string[] = [];
    const host = new EngineHost({
      mcpServer: { command: 'node', args: [] },
      runtimeDir: path.join(root, 'runtime'),
      createAgent: (launch) => {
        launched.push(`${launch.agent}:${launch.run.model}`);
        return new EchoAgent();
      },
    });
    const empty = await host.createThread(project);
    const switched = await host.switchAgent(project, empty.id, 'antigravity');
    expect(switched).toMatchObject({ id: empty.id, agent: 'antigravity', run: { model: 'gemini-4-neon' } });

    const talked = await host.createThread(project, undefined, 'claude-code');
    await host.send(project, talked.id, '最初の発言');
    const forked = await host.switchAgent(project, talked.id, 'antigravity');
    expect(forked.id).not.toBe(talked.id);
    expect(forked.agent).toBe('antigravity');
    // 元のスレッドは Claude Code のまま残る
    expect((await host.listThreads(project)).find((t) => t.id === talked.id)?.agent).toBe('claude-code');
    // 引き継いだスレッドには、状況を確かめる1通が送られる
    await new Promise((r) => setTimeout(r, 300));
    expect(launched).toContain('antigravity:gemini-4-neon');
    await host.closeAll();
  });

  it('版を指定したモデルを覚え、エージェントを切り替えたら相手の既定のモデルにする', async () => {
    const host = new EngineHost({
      mcpServer: { command: 'node', args: [] },
      runtimeDir: path.join(root, 'runtime'),
      createAgent: () => new EchoAgent(),
    });
    const row = await host.createThread(project, undefined, 'claude-code');
    await host.setRunSettings(project, row.id, { model: 'claude-opus-4-8' });
    expect((await host.listThreads(project)).find((t) => t.id === row.id)?.run.model).toBe('claude-opus-4-8');
    expect((await host.switchAgent(project, row.id, 'antigravity')).run.model).toBe('gemini-4-neon');
    expect((await host.switchAgent(project, row.id, 'claude-code')).run.model).toBe('opus');
    await host.closeAll();
  });

  it('決まりの提案は、OK するまで入らない。却下すれば消える', async () => {
    const host = new EngineHost({ mcpServer: { command: 'node', args: [] }, runtimeDir: path.join(root, 'runtime'), createAgent: () => new EchoAgent() });
    const row = await host.createThread(project);
    await host.saveRules(project, 'project', '- 反映は言われたときだけ');
    await host.proposeRule(row.id, { scope: 'project', rule: '本番の DB は毎回 OK を取る', reason: '安全のため' });
    await host.proposeRule(row.id, { scope: 'project', rule: 'いらない決まり' });
    await expect(host.proposeRule(row.id, { scope: 'project', rule: '反映は言われたときだけ' })).rejects.toThrow('同じ決まり');
    const view = await host.rules(project);
    expect(view.project).toBe('- 反映は言われたときだけ\n');
    expect(view.proposals.map((p) => p.rule)).toEqual(['本番の DB は毎回 OK を取る', 'いらない決まり']);
    await host.answerRuleProposal(project, view.proposals[0]!.id, true);
    await host.answerRuleProposal(project, view.proposals[1]!.id, false);
    const after = await host.rules(project);
    expect(after.project).toBe('- 反映は言われたときだけ\n- 本番の DB は毎回 OK を取る\n');
    expect(after.proposals).toEqual([]);
    await expect(host.saveRules(project, 'project', 'あ'.repeat(1501))).rejects.toThrow('長くなりすぎ');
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

  it('終了するとき、送れないプロジェクトがあっても、ほかのプロジェクトのロックは手放す', async () => {
    const setup = async (name: string): Promise<{ remote: string; project: ProjectRef }> => {
      const remote = path.join(root, `${name}.git`);
      await git(root, ['init', '-q', '--bare', '-b', 'main', remote]);
      const dir = path.join(root, name);
      await git(root, ['clone', '-q', remote, dir]);
      await git(dir, ['commit', '-q', '--allow-empty', '-m', 'init']);
      await git(dir, ['push', '-q', 'origin', 'main']);
      return { remote, project: { id: name, name, path: dir } };
    };
    const broken = await setup('quit-broken');
    const fine = await setup('quit-fine');
    const make = (id: string) =>
      new EngineHost({
        mcpServer: { command: 'node', args: [] },
        runtimeDir: path.join(root, `quit-runtime-${id}`),
        device: { id, name: id },
        createAgent: () => new EchoAgent(),
      });
    const host = make('dev-a');
    for (const { project } of [broken, fine]) {
      expect(await host.lockStatus(project, { wait: true })).toMatchObject({ state: 'mine' });
    }
    rmSync(broken.remote, { recursive: true, force: true });
    await host.shutdown();

    const other = path.join(root, 'quit-fine-b');
    await git(root, ['clone', '-q', fine.remote, other]);
    const hostB = make('dev-b');
    expect(await hostB.lockStatus({ ...fine.project, path: other }, { wait: true })).toMatchObject({ state: 'mine', lock: { deviceName: 'dev-b' } });
    await hostB.shutdown();
  });

  it('閲覧のみの端末は、相手の変更を自動で取り込み、ロックは自分からは取らない。失敗しても閲覧のみのまま', async () => {
    const remote = path.join(root, 'follow-remote.git');
    await git(root, ['init', '-q', '--bare', '-b', 'main', remote]);
    const a = path.join(root, 'follow-a');
    await git(root, ['clone', '-q', remote, a]);
    await git(a, ['commit', '-q', '--allow-empty', '-m', 'init']);
    await git(a, ['push', '-q', 'origin', 'main']);
    const b = path.join(root, 'follow-b');
    await git(root, ['clone', '-q', remote, b]);
    const make = (id: string, name: string, heartbeatMs: number) =>
      new EngineHost({
        mcpServer: { command: 'node', args: [] },
        runtimeDir: path.join(root, `follow-runtime-${id}`),
        device: { id, name },
        heartbeatMs,
        createAgent: () => new EchoAgent(),
      });
    const hostA = make('dev-a', 'Windows', 60_000);
    const hostB = make('dev-b', 'MacBook', 100);
    const projA: ProjectRef = { id: 'p', name: 'app', path: a };
    const projB: ProjectRef = { id: 'p', name: 'app', path: b };
    await hostA.lockStatus(projA, { wait: true });
    const row = await hostA.createThread(projA);
    await hostA.send(projA, row.id, '1つ目');
    await hostA.saveProject(projA);
    expect(await hostB.lockStatus(projB, { wait: true })).toMatchObject({ state: 'other' });

    const seen: string[] = [];
    hostB.onProject((e) => seen.push(e.event.type));
    hostB.start();
    await hostA.send(projA, row.id, '2つ目');
    await hostA.saveProject(projA);
    await vi.waitFor(() => expect(seen).toContain('remote_updated'), { timeout: 15_000 });
    expect(JSON.stringify(await hostB.loadHistory(projB, row.id))).toContain('2つ目');

    // つながらないあいだも、書ける状態にはならない
    await rename(remote, `${remote}.off`);
    await new Promise((r) => setTimeout(r, 1500));
    expect(await hostB.lockStatus(projB)).toMatchObject({ state: 'other' });
    await rename(`${remote}.off`, remote);

    // 手放されたら「空き」と分かるが、自分からは取らない
    await hostA.shutdown();
    await vi.waitFor(async () => expect(await hostB.lockStatus(projB)).toMatchObject({ state: 'free' }), { timeout: 15_000 });
    expect(await hostB.refreshLock(projB)).toMatchObject({ state: 'mine' });
    await hostB.shutdown();
  }, 60_000);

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

    // 一覧は手元のブランチ（Iolite のスレッド専用のものは除く）
    await git(repo, ['branch', 'iolite/t-x']);
    expect((await host.listBranches(p2)).branches.sort()).toEqual(['feat/x', 'main']);
    // 作業ブランチを変えてフォルダも切り替える
    const moved = await host.setWorkBranch(p2, row.id, 'main', { switchFolder: true });
    expect(moved).toMatchObject({ thread: { workBranch: 'main' }, current: 'main' });

    writeFileSync(path.join(repo, 'a.txt'), '2\n');
    await expect(host.switchBranch(p2, 'feat/x')).rejects.toThrow('コミットしていない変更');
    // 切り替えられなくても作業ブランチは変え、理由を返す
    const blocked = await host.setWorkBranch(p2, row.id, 'feat/x', { switchFolder: true });
    expect(blocked.thread.workBranch).toBe('feat/x');
    expect(blocked.current).toBe('main');
    expect(blocked.switchError).toContain('コミットしていない変更');
    await expect(host.setWorkBranch(p2, row.id, 'nope')).rejects.toThrow('見つかりません');

    // フォルダがどのブランチにも乗っていない（main を別の worktree で開いている）ときは、同じコミットを指す main とみなす
    await git(repo, ['checkout', '-q', '--', 'a.txt']);
    await git(repo, ['checkout', '-q', '--detach', 'main']);
    expect(await host.folderHead(p2)).toEqual({ name: 'main', detached: true });
    expect(await host.currentBranch(p2)).toBe('main');
    const fresh = await host.createThread(p2);
    expect(fresh.workBranch).toBe('main');
    await expect(host.switchBranch(p2, '--force')).rejects.toThrow('名前が正しくありません');
    await host.closeAll();
  });

  it('スレッドの作業フォルダを、同じリポジトリの別の worktree に変えられる', async () => {
    const repo = path.join(root, 'folders');
    await git(root, ['init', '-q', '-b', 'main', repo]);
    writeFileSync(path.join(repo, 'a.txt'), '1\n');
    await git(repo, ['add', '-A']);
    await git(repo, ['commit', '-q', '-m', 'first']);
    const other = path.join(root, 'folders-mahjong');
    await git(repo, ['worktree', 'add', '-q', '-b', 'feat/mahjong', other]);
    await git(repo, ['worktree', 'add', '-q', '-b', 'iolite/t-x', path.join(root, 'folders-iolite')]);
    const p3: ProjectRef = { id: 'p3', name: 'folders', path: repo };
    const host = new EngineHost({
      mcpServer: { command: 'node', args: [] },
      runtimeDir: path.join(root, 'runtime'),
      createAgent: () => new EchoAgent(),
    });
    // Iolite のスレッド専用の worktree は出さない
    const folders = await host.listFolders(p3);
    expect(folders.map((f) => [f.name, f.branch, f.root])).toEqual([
      ['folders', 'main', true],
      ['folders-mahjong', 'feat/mahjong', false],
    ]);

    const row = await host.createThread(p3);
    const moved = await host.setThreadFolder(p3, row.id, other);
    expect(moved.workBranch).toBe('feat/mahjong');
    expect(moved.folder).toMatchObject({ name: 'folders-mahjong', head: { name: 'feat/mahjong', detached: false } });
    expect(await host.threadCwd(p3, row.id)).toBe(path.resolve(other));
    await expect(host.setThreadFolder(p3, row.id, root)).rejects.toThrow('作業フォルダではありません');

    // 戻すとプロジェクトのフォルダで作業する
    const back = await host.setThreadFolder(p3, row.id);
    expect(back.folder).toBeUndefined();
    expect(back.workBranch).toBe('main');
    expect(await host.threadCwd(p3, row.id)).toBe(repo);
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

  it('Claude のセッションを取り込むと、作業ブランチを覚え、元のセッションを写しで開いて状況を整理させる1通を送る', async () => {
    const repo = path.join(root, 'imported');
    await git(root, ['init', '-q', '-b', 'main', repo]);
    const claudeDir = path.join(root, 'claude-projects', 'imported');
    mkdirSync(claudeDir, { recursive: true });
    const line = (v: object) => JSON.stringify(v);
    writeFileSync(
      path.join(claudeDir, 'sess-1.jsonl'),
      [
        line({ type: 'user', message: { content: '麻雀の続き' }, cwd: repo, gitBranch: 'feat/mahjong', timestamp: '2026-12-18T00:00:00Z' }),
        line({ type: 'ai-title', aiTitle: 'メモの mahjong-plan' }),
      ].join('\n'),
    );
    const launches: AgentLaunch[] = [];
    const sent: string[] = [];
    const host = new EngineHost({
      mcpServer: { command: 'node', args: [] },
      runtimeDir: path.join(root, 'runtime'),
      claudeProjectsDir: path.join(root, 'claude-projects'),
      claudeIncludeTemporary: true,
      createAgent: (launch) => {
        launches.push(launch);
        const agent = new EchoAgent();
        const send = agent.send.bind(agent);
        agent.send = (text: string) => {
          sent.push(text);
          send(text);
        };
        return agent;
      },
    });
    const p4: ProjectRef = { id: 'p4', name: 'imported', path: repo };
    const groups = await host.listClaudeImports();
    const group = groups.find((g) => path.resolve(g.cwd) === path.resolve(repo));
    expect(group?.sessions[0]).toMatchObject({ sessionId: 'sess-1', title: 'メモの mahjong-plan', branch: 'feat/mahjong' });

    const [row] = await host.importClaudeSessions(p4, ['sess-1'], { orient: true });
    expect(row).toMatchObject({ title: 'メモの mahjong-plan', workBranch: 'feat/mahjong', importPending: true });
    // 裏で送られるのを待つ
    for (let i = 0; i < 100 && sent.length < 2; i++) await new Promise((r) => setTimeout(r, 50));
    expect(launches[0]).toMatchObject({ resumeSessionId: 'sess-1', forkSession: true });
    expect(sent[0]).toContain(ORIENT_PROMPT);
    expect(sent[1]).toContain('Iolite で続けます');
    await host.closeAll();
  });
});
