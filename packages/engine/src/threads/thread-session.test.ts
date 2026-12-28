import { formatLog } from './log.ts';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentEvent,
  BackgroundTask,
  AgentEventListener,
  AgentSession,
  Effort,
  ImageInput,
  PermissionMode,
} from '../agents/types.ts';
import { git } from '../store/git.ts';
import { StateStore } from '../store/state-store.ts';
import { TURN_REMINDER } from './resume-packet.ts';
import { emptySummary, mergeSummary } from './summary.ts';
import { type AgentLaunch, IOLITE_TOOLS, type ThreadEvent, canReopen, ThreadSession, type ThreadSessionOptions } from './thread-session.ts';
import { ThreadStore } from './thread-store.ts';

/** 決まった返事をする偽物のエージェント */
class FakeAgent implements AgentSession {
  readonly launch: AgentLaunch;
  readonly received: string[] = [];
  closed = false;
  readonly #listeners = new Set<AgentEventListener>();
  readonly #reply: (text: string, agent: FakeAgent) => Promise<AgentEvent[]>;

  constructor(launch: AgentLaunch, reply: (text: string, agent: FakeAgent) => Promise<AgentEvent[]>) {
    this.launch = launch;
    this.#reply = reply;
  }
  on(l: AgentEventListener) {
    this.#listeners.add(l);
    return () => this.#listeners.delete(l);
  }
  /** 送られた画像（送信ごと） */
  readonly images: (readonly ImageInput[] | undefined)[] = [];
  send(text: string, images?: readonly ImageInput[]) {
    this.received.push(text);
    this.images.push(images);
    void this.#reply(text, this).then((events) => {
      for (const e of events) for (const l of [...this.#listeners]) l(e);
    });
  }
  /** その場で切り替えた記録 */
  readonly switched: string[] = [];
  respondPermission() {}
  async setPermissionMode(mode: PermissionMode) {
    this.switched.push(`mode:${mode}`);
  }
  async setModel(model: string | undefined) {
    this.switched.push(`model:${model ?? '既定'}`);
  }
  async setEffort(effort: Effort | undefined) {
    this.switched.push(`effort:${effort ?? '既定'}`);
  }
  async rename(name: string) {
    this.switched.push(`name:${name}`);
  }
  /** CLI 側からイベントを送ったことにする */
  push(e: AgentEvent) {
    for (const l of [...this.#listeners]) l(e);
  }
  async interrupt() {}
  async close() {
    this.closed = true;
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

beforeAll(() => {
  for (const [k, v] of Object.entries(IDENTITY)) {
    envBackup[k] = process.env[k];
    process.env[k] = v;
  }
  root = mkdtempSync(path.join(tmpdir(), 'iolite-thread-'));
});
afterAll(() => {
  for (const [k, v] of Object.entries(envBackup)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(root, { recursive: true, force: true });
});

let threads: ThreadStore;
let threadId = '';
let agents: FakeAgent[];
let events: ThreadEvent[];
/** 次の返答で報告するコンテキストの使用率 */
let nextRatio = 0.1;

const fakeSessionId = (n: number) => `sess-${n}`;

function makeSession(settings = {}, extra: Partial<Pick<ThreadSessionOptions, 'sessionNamePrefix' | 'rules' | 'sessionExists' | 'onFollowUp'>> = {}) {
  const session = new ThreadSession({
    ...extra,
    threads,
    threadId,
    cwd: path.join(root, 'repo'),
    projectRoot: path.join(root, 'repo'),
    mcpServer: { command: 'node', args: ['server.ts'] },
    runtimeDir: path.join(root, 'runtime'),
    settings,
    createAgent: (launch) => {
      const agent = new FakeAgent(launch, async (text) => {
        // 要約を頼まれたら write_handover を呼んだことにする
        if (text.includes('write_handover')) {
          await threads.saveSummary(threadId, mergeSummary(emptySummary(), { now: `要約${agents.length}`, sections: { 進捗: '途中' } }));
          return [
            { type: 'tool_call', toolUseId: 'h1', name: IOLITE_TOOLS.writeHandover, input: {} },
            { type: 'tool_result', toolUseId: 'h1', content: '保存しました', isError: false },
            { type: 'assistant_text', text: '更新しました' },
            { type: 'turn_completed', isError: false, resultText: '更新しました' },
          ];
        }
        return [
          { type: 'session_started', sessionId: fakeSessionId(agents.length), model: 'opus', cwd: '' },
          { type: 'tool_call', toolUseId: 'r1', name: 'Read', input: { file_path: 'a.ts' } },
          { type: 'tool_result', toolUseId: 'r1', content: '...', isError: false },
          { type: 'assistant_text', text: `「${text.split('\n')[0]}」への返事` },
          {
            type: 'turn_completed',
            isError: false,
            resultText: '',
            contextUsage: { used: nextRatio * 1000, size: 1000, ratio: nextRatio },
          },
        ];
      });
      agents.push(agent);
      return agent;
    },
  });
  session.on((e) => events.push(e));
  return session;
}

beforeAll(async () => {
  const repo = path.join(root, 'repo');
  await git(root, ['init', '-q', '-b', 'main', repo]);
});

beforeEach(async () => {
  threads = new ThreadStore(await StateStore.open({ repoPath: path.join(root, 'repo') }));
  threadId = (await threads.create({ title: 'テストのスレッド' })).id;
  agents = [];
  events = [];
  nextRatio = 0.1;
});

describe('ThreadSession', () => {
  it('閉じて開き直すと、同じセッションの続きから開く。入れ替えたあとと、往復の数が合わないときは新しく始める', async () => {
    const exists = { sessionExists: () => true };
    const first = makeSession({}, exists);
    await first.send('1つ目');
    await first.close();
    const second = makeSession({}, exists);
    await second.send('2つ目');
    expect(agents[1]!.launch.resumeSessionId).toBe('sess-1');
    expect(agents[1]!.launch.forkSession).toBeUndefined();
    expect(agents[1]!.received[0]).toContain('続きから再開しました');
    await second.send('3つ目');
    expect(agents[1]!.received[1]).not.toContain('続きから再開しました');
    // 要約で入れ替えたら、古いセッションには戻らない
    await second.swap('manual');
    const third = makeSession({}, exists);
    await third.send('4つ目');
    expect(agents[2]!.launch.resumeSessionId).toBeUndefined();
    await third.close();
    // ほかの端末で進んだ（往復の数が違う）
    await threads.saveState(threadId, { ...(await threads.state(threadId)), turns: 9 });
    await makeSession({}, exists).send('5つ目');
    expect(agents[3]!.launch.resumeSessionId).toBeUndefined();
  });

  it('控えは1時間以内か、小さくて1日以内のときだけ使う', () => {
    const at = '2026-12-22T00:00:00.000Z';
    const time = (h: number) => new Date(at).getTime() + h * 3_600_000;
    const rec = { agent: 'claude-code' as const, cwd: 'a', turns: 3, used: 150_000, at };
    const now = { agent: 'claude-code' as const, cwd: 'a', turns: 3 };
    expect(canReopen(rec, { ...now, time: time(0.5) })).toBe(true);
    expect(canReopen(rec, { ...now, time: time(2) })).toBe(false);
    expect(canReopen({ ...rec, used: 60_000 }, { ...now, time: time(2) })).toBe(true);
    expect(canReopen({ ...rec, used: 60_000 }, { ...now, time: time(25) })).toBe(false);
    expect(canReopen(rec, { ...now, cwd: 'b', time: time(0.5) })).toBe(false);
  });

  it('割合が低くても、使ったトークンが上限を超えたら入れ替える', async () => {
    const session = makeSession({ swapTokens: 100 });
    await session.send('重い作業');
    expect(events).toContainEqual({ type: 'session_swapped', reason: 'context', summaryUpdated: true });
  });

  it('図は、開き直しても見られるように全体を記録する。ほかの操作は先頭だけ', async () => {
    const session = makeSession();
    let sent = false;
    session.on((e) => {
      if (e.type !== 'tool_call' || sent) return;
      sent = true;
      agents[0]!.push({ type: 'tool_call', toolUseId: 'v1', name: IOLITE_TOOLS.showVisual, input: { title: '案', html: 'あ'.repeat(5000) } });
      agents[0]!.push({ type: 'tool_call', toolUseId: 'b1', name: 'Bash', input: { command: 'x'.repeat(5000) } });
    });
    await session.send('お願い');
    const log = await threads.readLog(threadId);
    const input = (name: string) => log.flatMap((e) => (e.role === 'tool' && e.name === name ? [e.input] : []))[0]!;
    expect((JSON.parse(input(IOLITE_TOOLS.showVisual)) as { html: string }).html).toHaveLength(5000);
    expect(input('Bash').length).toBeLessThan(400);
    expect(formatLog(log).length).toBeLessThan(2000);
    expect(agents[0]!.launch.allowedTools).toContain(IOLITE_TOOLS.showVisual);
  });

  it('質問への答えを、会話の記録に残す', async () => {
    const session = makeSession();
    session.on((e) => {
      if (e.type === 'tool_call') session.respondPermission('q1', { behavior: 'allow', answers: { '反映しますか？': '反映する' } });
    });
    await session.send('お願い');
    await vi.waitFor(async () => {
      const log = await threads.readLog(threadId);
      expect(log).toContainEqual(expect.objectContaining({ turn: 1, role: 'user', text: '質問への回答\n・反映しますか？\n  → 反映する' }));
    });
  });

  it('決まりを引き継ぎに入れ、途中で変わったら次の発言で1回だけ知らせる', async () => {
    let rules: { common?: string } = { common: '- 返答は日本語' };
    const session = makeSession({}, { rules: async () => rules });
    await session.send('1');
    expect(readFileSync(agents[0]!.launch.appendSystemPromptFile, 'utf8')).toContain('- 返答は日本語');
    expect(agents[0]!.received[0]).not.toContain('決まりを変えました');
    rules = { common: '- コミットは頼まれたときだけ' };
    await session.send('2');
    expect(agents[0]!.received[1]).toContain('- コミットは頼まれたときだけ');
    await session.send('3');
    expect(agents[0]!.received[2]).not.toContain('決まりを変えました');
  });

  it('最初の発言で再開パケット付きのセッションを起動し、日本語の指定を添えて送る', async () => {
    const session = makeSession();
    await session.send('こんにちは');

    expect(agents).toHaveLength(1);
    const agent = agents[0]!;
    expect(agent.received[0]).toBe(`こんにちは\n\n${TURN_REMINDER}`);
    const packet = readFileSync(agent.launch.appendSystemPromptFile, 'utf8');
    expect(packet).toContain('テストのスレッド');
    expect(packet).toContain('日本語で書く');
    const mcp = JSON.parse(readFileSync(agent.launch.mcpConfigPath, 'utf8'));
    expect(mcp.mcpServers.iolite.env.IOLITE_THREAD_DIR).toBe(threads.threadDir(threadId));
    expect(agent.launch.allowedTools).toContain(IOLITE_TOOLS.writeHandover);

    const log = await threads.readLog(threadId);
    expect(log.map((e) => e.role)).toEqual(['user', 'tool', 'assistant']);
    expect(log[0]).toMatchObject({ turn: 1, text: 'こんにちは' }); // 指定を添える前の文を残す
    expect((await threads.state(threadId)).turns).toBe(1);
    expect(events.some((e) => e.type === 'assistant_text')).toBe(true);
  });

  it('使用率がしきい値を超えたら、要約を更新させてから入れ替える', async () => {
    const session = makeSession({ swapThreshold: 0.4 });
    await session.send('一つ目');
    nextRatio = 0.45;
    await session.send('二つ目');

    expect(agents[0]!.received.at(-1)).toContain('入れ替えます');
    expect(agents[0]!.closed).toBe(true);
    expect(session.hasLiveSession).toBe(false);
    expect(events).toContainEqual({ type: 'session_swapped', reason: 'context', summaryUpdated: true });
    // 裏のターンの返事は作者に見せない
    expect(events.filter((e) => e.type === 'assistant_text').map((e) => (e as { text: string }).text)).not.toContain('更新しました');
    expect((await threads.state(threadId)).summaryTurn).toBe(2);

    // 次の発言で新しいセッションが、要約と直近の会話を持って起動する
    nextRatio = 0.1;
    await session.send('三つ目');
    expect(agents).toHaveLength(2);
    const packet = readFileSync(agents[1]!.launch.appendSystemPromptFile, 'utf8');
    expect(packet).toContain('要約1');
    expect(packet).toContain('### 進捗');
    expect(packet).toContain('二つ目');
    expect(packet).not.toContain('往復前のもの');
    // 今送っている発言はパケットに入れない（終わった往復だけ）
    expect(packet).not.toContain('三つ目');
  });

  it('要約の更新から一定の往復が過ぎたら、入れ替えずに要約だけ頼む', async () => {
    const session = makeSession({ summaryEveryTurns: 2 });
    await session.send('一つ目');
    expect(agents[0]!.received).toHaveLength(1);
    await session.send('二つ目');
    expect(agents[0]!.received).toHaveLength(3);
    expect(agents[0]!.received[2]).toContain('要約を更新してください');
    expect(session.hasLiveSession).toBe(true);
    expect(events).toContainEqual({ type: 'summary_updated' });
    expect((await threads.state(threadId)).summaryTurn).toBe(2);
  });

  it('手動の入れ替え（タスクの区切り）もできる', async () => {
    const session = makeSession();
    await session.send('一つ目');
    await session.swap('task_boundary');
    expect(events).toContainEqual({ type: 'session_swapped', reason: 'task_boundary', summaryUpdated: true });
    expect(agents[0]!.closed).toBe(true);
  });

  it('返答の途中に送ると断る', async () => {
    const session = makeSession();
    const first = session.send('一つ目');
    await expect(session.send('割り込み')).rejects.toThrow('返答の途中');
    await first;
  });

  it('モード・モデル・思考の量はスレッドに残り、次のセッションの起動に使う', async () => {
    const session = makeSession();
    await session.updateRun({ permissionMode: 'acceptEdits', model: 'sonnet', effort: 'high' });
    await session.send('一つ目');
    expect(agents[0]!.launch.run).toEqual({ permissionMode: 'acceptEdits', model: 'sonnet', effort: 'high' });
    expect(agents[0]!.switched).toEqual([]);
    expect(events).toContainEqual({ type: 'run_settings', run: { permissionMode: 'acceptEdits', model: 'sonnet', effort: 'high' } });
  });

  it('モードは動いているセッションにすぐ伝え、モデルと思考の量は次の送信の前に当てる', async () => {
    const session = makeSession();
    await session.send('一つ目');
    const agent = agents[0]!;
    await session.updateRun({ permissionMode: 'plan', model: 'haiku', effort: 'low' });
    expect(agent.switched).toEqual(['mode:plan']);
    await session.send('二つ目');
    expect(agent.switched).toEqual(['mode:plan', 'model:haiku', 'effort:low']);
    expect((await threads.state(threadId)).run).toEqual({ permissionMode: 'plan', model: 'haiku', effort: 'low' });
  });

  it('CLI 側でモードが変わったら（計画の承認など）スレッドの設定に残す', async () => {
    const session = makeSession();
    await session.updateRun({ permissionMode: 'plan' });
    await session.send('一つ目');
    agents[0]!.push({ type: 'mode_changed', mode: 'acceptEdits' });
    await new Promise((r) => setTimeout(r, 200));
    expect((await threads.state(threadId)).run?.permissionMode).toBe('acceptEdits');
    expect(events).toContainEqual({ type: 'run_settings', run: { permissionMode: 'acceptEdits', model: 'opus', effort: 'medium' } });
  });

  it('画像は送信に添え、ファイルは置き場に写して場所を伝える。ログには名前だけ残す', async () => {
    const src = mkdtempSync(path.join(root, 'attach-'));
    const png = path.join(src, 'shot.png');
    const csv = path.join(src, 'data.csv');
    writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    writeFileSync(csv, 'a,b\n1,2\n');
    const session = makeSession();
    await session.send('これを見て', [
      { kind: 'image', name: 'shot.png', path: png, mediaType: 'image/png' },
      { kind: 'file', name: 'data.csv', path: csv },
    ]);
    const agent = agents[0]!;
    expect(agent.images[0]).toEqual([{ mediaType: 'image/png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64') }]);
    const copied = path.join(session.attachmentsDir, '1-2-data.csv');
    expect(agent.received[0]).toContain(`- data.csv：${copied}`);
    expect(readFileSync(copied, 'utf8')).toBe('a,b\n1,2\n');
    expect(agent.launch.addDirs).toEqual([session.attachmentsDir]);
    const log = await threads.readLog(threadId);
    expect(log[0]).toMatchObject({ role: 'user', text: 'これを見て', attachments: ['shot.png', 'data.csv'] });
  });

  it('取り込んだスレッドは、最初のセッションで元のセッションを写しとして開き、要約を書かせてから閉じる', async () => {
    const state = await threads.state(threadId);
    await threads.saveState(threadId, { ...state, importSessionId: 'claude-session-1' });
    const session = makeSession();
    await session.send('続きをお願いします');
    const agent = agents[0]!;
    expect(agent.launch).toMatchObject({ resumeSessionId: 'claude-session-1', forkSession: true });
    expect(agent.received[1]).toContain('Iolite で続けます');
    expect(agent.closed).toBe(true);
    expect(events).toContainEqual({ type: 'session_swapped', reason: 'import', summaryUpdated: true });
    expect((await threads.state(threadId)).importSessionId).toBeUndefined();
    // 次は要約から、ふつうに起動する
    await session.send('次');
    expect(agents[1]!.launch.resumeSessionId).toBeUndefined();
  });

  it('セッションに「Iolite：プロジェクト／スレッド名」の名前を付け、引き継ぎにも書き、名前を変えたら合わせる', async () => {
    const session = makeSession({}, { sessionNamePrefix: 'Iolite：repo／' });
    await session.send('一つ目');
    const agent = agents[0]!;
    expect(agent.launch.sessionName).toBe('Iolite：repo／テストのスレッド');
    expect(readFileSync(agent.launch.appendSystemPromptFile, 'utf8')).toContain('「Iolite：repo／テストのスレッド」という名前で出ます');
    expect(readFileSync(agent.launch.appendSystemPromptFile, 'utf8')).toContain(`作業フォルダ（${agent.launch.cwd}）で動きます`);
    await session.rename('新しい名前');
    expect(agent.switched).toContain('name:Iolite：repo／新しい名前');
  });

  it('update_plan の結果が届いたら、保存されたやることリストを知らせる', async () => {
    const session = new ThreadSession({
      threads,
      threadId,
      cwd: path.join(root, 'repo'),
      projectRoot: path.join(root, 'repo'),
      mcpServer: { command: 'node', args: ['server.ts'] },
      runtimeDir: path.join(root, 'runtime'),
      createAgent: (launch) => {
        const agent = new FakeAgent(launch, async () => {
          // MCP サーバーが書く代わりに、ここで plan.json を書く
          writeFileSync(
            path.join(threads.threadDir(threadId), 'plan.json'),
            JSON.stringify({ items: [{ content: '調べる', status: 'in_progress' }], updatedAt: 'x' }),
          );
          return [
            { type: 'tool_call', toolUseId: 'p1', name: IOLITE_TOOLS.updatePlan, input: {} },
            { type: 'tool_result', toolUseId: 'p1', content: '更新しました', isError: false },
            { type: 'turn_completed', isError: false, resultText: '' },
          ];
        });
        agents.push(agent);
        return agent;
      },
    });
    session.on((e) => events.push(e));
    await session.send('進めて');
    await new Promise((r) => setTimeout(r, 100));
    expect(events).toContainEqual({ type: 'plan_updated', plan: { items: [{ content: '調べる', status: 'in_progress' }], updatedAt: 'x' } });
    expect(agents[0]!.launch.allowedTools).toContain(IOLITE_TOOLS.updatePlan);
  });

  it('返答の途中に送った発言は、区切りで取り込まれるか、終わったあとの続きで受け取られ、取り下げもできる', async () => {
    /** 送られたものを覚えておき、テストからイベントを流す偽物 */
    class QueueAgent extends FakeAgent {
      readonly uuids: string[] = [];
      cancelled: string[] = [];
      interrupted = 0;
      override async interrupt() {
        this.interrupted++;
      }
      override send(text: string, images?: readonly ImageInput[], uuid?: string) {
        if (uuid) this.uuids.push(uuid);
        else this.received.push(text);
        void images;
      }
      async cancelQueued(uuid: string) {
        this.cancelled.push(uuid);
        return true;
      }
    }
    let agent: QueueAgent | undefined;
    const session = new ThreadSession({
      threads,
      threadId,
      cwd: path.join(root, 'repo'),
      projectRoot: path.join(root, 'repo'),
      mcpServer: { command: 'node', args: ['server.ts'] },
      runtimeDir: path.join(root, 'runtime'),
      createAgent: (launch) => (agent = new QueueAgent(launch, async () => [])),
    });
    session.on((e) => events.push(e));
    const tick = () => new Promise((r) => setTimeout(r, 30));

    let done = false;
    const sending = session.send('最初').then(() => (done = true));
    // 起動して最初の発言を渡すまで待つ
    for (let i = 0; i < 100 && !agent?.received.length; i++) await tick();
    // 待ちがなければ、今すぐ送信しても止めない
    expect(await session.sendQueuedNow()).toBe(false);
    expect(agent!.interrupted).toBe(0);
    // 1つめ：区切りで取り込まれる
    const a = session.queue('追記A');
    // 2つめ：取り込まれる前に返答が終わる → 続けてそれへの返答を待つ
    const b = session.queue('追記B');
    // 3つめ：取り下げる
    const c = session.queue('追記C');
    expect(agent!.uuids).toEqual([a, b, c]);
    expect(await session.cancelQueued(c)).toEqual({ cancelled: true, text: '追記C' });
    // 今すぐ送信：いまの作業だけを止め、待ちは取り下げずに続けて受け取る
    expect(await session.sendQueuedNow()).toBe(true);
    expect(agent!.interrupted).toBe(1);
    expect(agent!.cancelled).toEqual([c]);
    agent!.push({ type: 'turn_completed', isError: true, resultText: '' });
    await tick();
    expect(done).toBe(false);
    agent!.push({ type: 'user_replayed', uuid: a });
    agent!.push({ type: 'turn_completed', isError: false, resultText: '' });
    await tick();
    expect(done).toBe(false);
    agent!.push({ type: 'user_replayed', uuid: b });
    agent!.push({ type: 'turn_completed', isError: false, resultText: '' });
    await sending;

    const kinds = events.filter((e) => e.type.startsWith('queued')).map((e) => e.type);
    expect(kinds).toEqual(['queued', 'queued', 'queued', 'queued_cancelled', 'queued_consumed', 'queued_consumed']);
    const log = await threads.readLog(threadId);
    expect(log.filter((l) => l.role === 'user').map((l) => l.text)).toContain('追記A');
    expect(log.filter((l) => l.role === 'user').map((l) => l.text)).not.toContain('追記C');
  });

  describe('中断', () => {
    const done: AgentEvent = { type: 'turn_completed', isError: false, resultText: '' };
    const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
    /** 最初の発言は interrupt まで終わらず、そのあとの発言にはすぐ答える */
    async function start(first: AgentEvent[]) {
      class StopAgent extends FakeAgent {
        cancelQueued = async () => false;
        override async interrupt() {
          this.push({ type: 'turn_completed', isError: true, resultText: '' });
        }
      }
      const { id: threadId } = await threads.create({ title: '中断' });
      const got: ThreadEvent[] = [];
      let agent: StopAgent | undefined;
      const session = new ThreadSession({
        threads,
        threadId,
        cwd: path.join(root, 'repo'),
        projectRoot: path.join(root, 'repo'),
        mcpServer: { command: 'node', args: ['server.ts'] },
        runtimeDir: path.join(root, 'runtime'),
        settings: { stopGraceMs: 60 },
        createAgent: (launch) =>
          (agent = new StopAgent(launch, async (text) => (text.startsWith('作業') ? first : [{ type: 'assistant_text', text: `返事：${text.slice(0, 12)}` }, done]))),
      });
      session.on((e) => got.push(e));
      const sending = session.send('作業して');
      for (let i = 0; i < 100 && !agent?.received.length; i++) await tick();
      await tick();
      return { session, sending, got, agent: agent!, log: () => threads.readLog(threadId) };
    }
    const tool: AgentEvent = { type: 'tool_call', toolUseId: 't', name: 'Bash', input: {} };

    it('中断を記録し、ひとこと返させる。失敗としては見せない', async () => {
      const { session, sending, got, agent, log } = await start([{ type: 'assistant_text', text: '始めます' }, tool]);
      await session.interrupt();
      await sending;
      expect(agent.received).toHaveLength(2);
      expect(agent.received[1]).toContain('中断しました');
      expect(got.filter((e) => e.type === 'interrupted')).toHaveLength(1);
      expect(got.some((e) => e.type === 'turn_completed' && e.isError)).toBe(false);
      const entries = await log();
      expect(entries.map((e) => e.role)).toEqual(['user', 'tool', 'assistant', 'notice', 'assistant']);
      expect(new Set(entries.map((e) => e.turn)).size).toBe(1);
      expect(formatLog(entries)).toContain('[作者の操作] 中断しました');
    });

    it('何も始まっていないとき・すぐ次の発言が来たとき・待ちを入力欄に戻したときは、返させない', async () => {
      const early = await start([]);
      await early.session.interrupt();
      await early.sending;
      expect(early.agent.received).toHaveLength(1);
      expect((await early.log()).map((e) => e.role)).toEqual(['user', 'notice']);

      const next = await start([tool]);
      await next.session.interrupt();
      next.session.queue('やっぱりこっち');
      await next.sending;
      expect(next.agent.received).toHaveLength(2);
      expect(next.agent.received[1]).toContain('やっぱりこっち');

      const back = await start([tool]);
      back.agent.cancelQueued = async () => true;
      back.session.queue('追記');
      expect(await back.session.interrupt()).toEqual(['追記']);
      await back.sending;
      expect(back.agent.received.some((t) => t.includes('Iolite より：作者がいまの返答を中断'))).toBe(false);
    });
  });

  describe('裏の作業', () => {
    const task = { id: 'b', description: 'テストを動かす' };
    const init: AgentEvent = { type: 'session_started', sessionId: 'sess-1', model: 'opus', cwd: '' };
    const reply = (text: string): AgentEvent[] => [
      init,
      { type: 'assistant_text', text },
      { type: 'turn_completed', isError: false, resultText: '' },
    ];
    const pushAll = (list: AgentEvent[]) => list.forEach((e) => agents[0]!.push(e));
    /** 最初の返答の途中で、裏の作業が始まる */
    const startsInFirstReply = (session: ThreadSession, t: BackgroundTask) => {
      let started = false;
      session.on((e) => {
        if (e.type !== 'assistant_text' || started) return;
        started = true;
        agents[0]!.push({ type: 'background_tasks', tasks: [t] });
      });
    };
    const texts = () => events.flatMap((e) => (e.type === 'assistant_text' ? [e.text] : []));

    it('サブエージェントの様子は、返答の途中でも外でも一度だけ知らせ、記録には入れない', async () => {
      const session = makeSession();
      const e: AgentEvent = { type: 'subagent', id: 'p', update: { kind: 'text', text: '子の文章' } };
      let sent = false;
      session.on((x) => {
        if (x.type !== 'assistant_text' || sent) return;
        sent = true;
        agents[0]!.push(e);
      });
      await session.send('始めて');
      expect(events.filter((x) => x.type === 'subagent')).toHaveLength(1);
      agents[0]!.push(e);
      expect(events.filter((x) => x.type === 'subagent')).toHaveLength(2);
      expect(JSON.stringify(await threads.readLog(threadId))).not.toContain('子の文章');
    });

    it('終わったあとに自分から始まった返答を、画面と記録に入れる（往復の数は増やさない）', async () => {
      let followUps = 0;
      const session = makeSession({}, { onFollowUp: () => followUps++ });
      await session.send('始めて');
      agents[0]!.push({ type: 'background_tasks', tasks: [task] });
      agents[0]!.push({ type: 'background_tasks', tasks: [] });
      expect(events.filter((e) => e.type === 'background_tasks')).toHaveLength(2);
      // 受け取り始める前に届いた分も落とさず、続けて2つ始まっても両方受け取る
      pushAll([...reply('終わりました'), ...reply('もう1つ')]);
      expect(followUps).toBe(1);
      expect(session.hasFollowUp).toBe(true);
      await session.receiveFollowUp();
      expect(session.hasFollowUp).toBe(false);
      expect(texts().slice(-2)).toEqual(['終わりました', 'もう1つ']);
      const log = await threads.readLog(threadId);
      expect(log.filter((l) => l.role === 'assistant').map((l) => l.text).slice(-2)).toEqual(['終わりました', 'もう1つ']);
      expect((await threads.state(threadId)).turns).toBe(1);
      expect(agents[0]!.received).toHaveLength(1);
    });

    it('裏の作業を動かしていなければ、ターンの外のイベントは続きの返答とみなさない', async () => {
      const session = makeSession();
      await session.send('こんにちは');
      agents[0]!.push(init);
      expect(session.hasFollowUp).toBe(false);
    });

    it('裏の作業が動いているうちは入れ替えを待ち、3往復で待つのをやめる', async () => {
      nextRatio = 0.9;
      const session = makeSession({ swapThreshold: 0.5 });
      const swapped = () => events.filter((e) => e.type === 'session_swapped').length;
      startsInFirstReply(session, task);
      await session.send('1');
      await session.send('2');
      await session.send('3');
      expect(swapped()).toBe(0);
      await session.send('4');
      expect(swapped()).toBe(1);
      // セッションと一緒に裏の作業も止まる
      expect(events.findLast((e) => e.type === 'background_tasks')).toEqual({ type: 'background_tasks', tasks: [] });
      expect(events.findLast((e) => e.type === 'session_swapped')).toMatchObject({ stopped: ['テストを動かす'] });
      expect(agents[0]!.received.at(-1)).toContain('- コマンド：テストを動かす');
    });

    it('サブエージェントが動いているうちは、何往復しても入れ替えず、終わったあとに入れ替える', async () => {
      nextRatio = 0.6;
      const session = makeSession({ swapThreshold: 0.5 });
      const swaps = () => events.filter((e) => e.type === 'session_swapped');
      startsInFirstReply(session, { ...task, kind: 'agent' });
      await session.send('1');
      for (const n of ['2', '3', '4', '5', '6']) await session.send(n);
      expect(swaps()).toHaveLength(0);
      agents[0]!.push({ type: 'background_tasks', tasks: [] });
      await session.send('7');
      expect(swaps()).toHaveLength(1);
      expect(swaps()[0]).not.toHaveProperty('stopped');
    });

    it('サブエージェントが動いていても、コンテキストがあふれそうなら入れ替え、止まることを要約に書かせる', async () => {
      nextRatio = 0.85;
      const session = makeSession({ swapThreshold: 0.5 });
      startsInFirstReply(session, { ...task, kind: 'agent' });
      await session.send('1');
      expect(events.findLast((e) => e.type === 'session_swapped')).toMatchObject({ stopped: ['テストを動かす'] });
      expect(agents[0]!.received.at(-1)).toContain('- サブエージェント：テストを動かす');
    });
  });
});
