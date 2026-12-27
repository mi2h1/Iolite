import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  type AgentEvent,
  type AgentEventListener,
  type AgentSession,
  EngineHost,
  git,
  type HostEvent,
  type HostProjectEvent,
  type ProjectListing,
  type ThreadRow,
} from '@iolite/engine';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { checkServer, type ConnectionState, RemoteEngine } from './client.ts';
import { EngineServer } from './server.ts';

/** 合図するまで返答を終えない偽物のエージェント */
class ManualAgent implements AgentSession {
  static last: ManualAgent | undefined;
  static answers: string[] = [];
  readonly #listeners = new Set<AgentEventListener>();
  constructor() {
    ManualAgent.last = this;
  }
  on(l: AgentEventListener) {
    this.#listeners.add(l);
    return () => this.#listeners.delete(l);
  }
  emit(e: AgentEvent) {
    for (const l of [...this.#listeners]) l(e);
  }
  finish(text: string) {
    this.emit({ type: 'assistant_text', text });
    this.emit({ type: 'turn_completed', isError: false, resultText: '', contextUsage: { used: 1, size: 100, ratio: 0.01 } });
  }
  sent = 0;
  send() {
    this.sent += 1;
  }
  respondPermission(id: string) {
    ManualAgent.answers.push(id);
  }
  async interrupt() {}
  async close() {
    return 0;
  }
}

const TOKEN = 'test-token-test-token-test-token-0123';
const envBackup = { ...process.env };
let root = '';
let host: EngineHost;
let server: EngineServer;
let url = '';
let port = 0;
let project: ProjectListing;
const open: RemoteEngine[] = [];

beforeAll(async () => {
  for (const who of ['AUTHOR', 'COMMITTER']) {
    process.env[`GIT_${who}_NAME`] = 'Iolite Test';
    process.env[`GIT_${who}_EMAIL`] = 'test@example.invalid';
  }
  root = mkdtempSync(path.join(tmpdir(), 'iolite-server-'));
  // clone の元（https の URL を手元のフォルダに読み替える）
  const source = path.join(root, 'source', 'sample.git');
  await git(root, ['init', '-q', '-b', 'main', source]);
  writeFileSync(path.join(source, 'README.md'), 'sample\n');
  await git(source, ['add', '-A']);
  await git(source, ['commit', '-q', '-m', '最初']);
  Object.assign(process.env, {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `url.${path.join(root, 'source').replaceAll('\\', '/')}/.insteadOf`,
    GIT_CONFIG_VALUE_0: 'https://github.com/tester/',
  });
  const homePath = path.join(root, 'work', 'iolite-home');
  await git(root, ['init', '-q', '-b', 'main', homePath]);
  await git(homePath, ['commit', '-q', '--allow-empty', '-m', '最初']);
  host = new EngineHost({
    mcpServer: { command: 'node', args: [] },
    runtimeDir: path.join(root, 'runtime'),
    workspace: { homePath, localPathsFile: path.join(root, 'project-paths.json') },
    createAgent: () => new ManualAgent(),
  });
  server = new EngineServer({ host, token: TOKEN, name: 'テスト', address: '127.0.0.1', port: 0, runtimeDir: path.join(root, 'runtime'), waitMs: 100 });
  port = (await server.listen()).port;
  url = `http://127.0.0.1:${port}`;
});
afterEach(() => {
  for (const c of open.splice(0)) c.close();
});
afterAll(async () => {
  await server.close();
  await host.shutdown();
  process.env = envBackup;
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

/** 端末1台ぶん */
async function connect(at = url) {
  const events: HostEvent[] = [];
  const projectEvents: HostProjectEvent[] = [];
  const states: ConnectionState[] = [];
  let resets = 0;
  const engine = new RemoteEngine({
    url: at,
    token: TOKEN,
    onEvent: (e) => events.push(e),
    onProjectEvent: (e) => projectEvents.push(e),
    onState: (s) => states.push(s),
    onReset: () => resets++,
  });
  open.push(engine);
  engine.start();
  await vi.waitFor(() => expect(states.at(-1)?.state).toBe('connected'));
  return { engine, events, projectEvents, states, resets: () => resets, types: () => events.map((e) => e.event.type) };
}

describe('EngineServer', () => {
  it('外から届くアドレスでは待ち受けない', async () => {
    for (const address of ['0.0.0.0', '::', '192.168.0.2']) {
      const s = new EngineServer({ host, token: TOKEN, name: 'x', address, port: 0, runtimeDir: root });
      await expect(s.listen()).rejects.toThrow('待ち受けません');
    }
  });

  it('合言葉のない求め、ブラウザのページからの求め、別の名前での求めを断る', async () => {
    const status = (headers: Record<string, string>) =>
      new Promise<number | undefined>((resolve, reject) => {
        request({ host: '127.0.0.1', port, path: '/info', headers }, (res) => {
          res.resume();
          resolve(res.statusCode);
        })
          .on('error', reject)
          .end();
      });
    const auth = { authorization: `Bearer ${TOKEN}` };
    expect(await status({})).toBe(401);
    expect(await status({ authorization: 'Bearer wrong' })).toBe(401);
    expect(await status({ ...auth, origin: 'http://evil.example' })).toBe(403);
    expect(await status({ ...auth, host: 'evil.example' })).toBe(403);
    expect(await status(auth)).toBe(200);
    await expect(checkServer(url, 'wrong')).rejects.toThrow('合言葉が違います');
  });

  it('リポジトリを clone してプロジェクトにし、ほかの端末に知らせる', async () => {
    const [a, b] = [await connect(), await connect()];
    project = (await a.engine.call('cloneProject', ['https://github.com/tester/sample.git'])) as ProjectListing;
    expect(project.path).toBe(path.join(root, 'work', 'projects', 'sample'));
    await vi.waitFor(() => expect(b.projectEvents.map((e) => e.event.type)).toContain('projects_changed'));
    expect(a.projectEvents.map((e) => e.event.type)).not.toContain('projects_changed');
    for (const bad of ['ext::sh -c id', 'file:///etc', 'https://user:secret@github.com/tester/x', '--upload-pack=x']) {
      await expect(a.engine.call('cloneProject', [bad])).rejects.toThrow('URL');
    }
  });

  it('2台で同じ会話を見て、途中から開いた端末にも同じ進み具合が出る', async () => {
    const a = await connect();
    const b = await connect();
    const row = (await a.engine.call('createThread', [project.id])) as ThreadRow;
    await vi.waitFor(() => expect(b.projectEvents.map((e) => e.event.type)).toContain('threads_changed'));

    // 100ms ごとに聞き直しになる長さで、送信の終わりを待つ
    let finished = false;
    const sending = a.engine.call('send', [project.id, row.id, 'こんにちは', []]).then(() => (finished = true));
    await vi.waitFor(() => expect(ManualAgent.last?.sent).toBe(1));
    const agent = ManualAgent.last!;
    agent.emit({ type: 'text_delta', text: '途中' });
    agent.emit({ type: 'text_delta', text: 'まで' });
    agent.emit({ type: 'permission_request', requestId: 'r1', toolName: 'Bash', input: {} });
    await vi.waitFor(() => expect(b.types()).toContain('permission_request'));
    // 送った端末には自分の発言を送り返さない。ほかの端末には出す
    expect(b.events.find((e) => e.event.type === 'user_message')?.event).toMatchObject({ text: 'こんにちは' });
    expect(a.types()).not.toContain('user_message');

    // あとからつないだ端末
    const c = await connect();
    await vi.waitFor(() => expect(c.events.map((e) => e.event)).toContainEqual({ type: 'busy', busy: true }));
    await c.engine.call('openThread', [project.id, row.id]);
    await vi.waitFor(() => expect(c.types()).toContain('resync'));
    const resync = c.events.find((e) => e.event.type === 'resync')!.event;
    if (resync.type !== 'resync') throw new Error('resync ではありません');
    expect(resync.entries).toEqual([]);
    const live = resync.live!.events;
    expect(live[0]).toMatchObject({ type: 'user_message', text: 'こんにちは' });
    expect(live).toContainEqual({ type: 'text_delta', text: '途中まで' });
    expect(a.types()).not.toContain('resync');

    // 許可はどれか1台で答えればよい
    await c.engine.call('respondPermission', [row.id, 'r1', { behavior: 'allow' }]);
    await vi.waitFor(() => expect(a.types()).toContain('permission_answered'));
    await expect(b.engine.call('respondPermission', [row.id, 'r1', { behavior: 'allow' }])).rejects.toThrow('すでに答えています');
    expect(ManualAgent.answers).toEqual(['r1']);

    await new Promise((r) => setTimeout(r, 300));
    expect(finished).toBe(false);
    agent.finish('終わり');
    await sending;
    expect(agent.sent).toBe(1);
    await a.engine.call('openThread', [project.id, row.id]);
    await vi.waitFor(() => expect(a.types()).toContain('resync'));
    expect(a.events.find((e) => e.event.type === 'resync')?.event).toMatchObject({
      entries: [{ role: 'user', text: 'こんにちは' }, { role: 'assistant', text: '終わり' }],
    });
  });

  it('モデルを既定に戻す指定（undefined）が、通信で消えない', async () => {
    const { engine } = await connect();
    const row = (await engine.call('createThread', [project.id])) as ThreadRow;
    const changed = (await engine.call('setRunSettings', [project.id, row.id, { model: 'haiku' }])) as { model: string };
    expect(changed.model).toBe('haiku');
    const back = (await engine.call('setRunSettings', [project.id, row.id, { model: undefined }])) as { model: string };
    expect(back.model).toBe(row.run.model);
  });

  it('知らない操作と、オブジェクトの既定の名前は呼べない', async () => {
    const { engine } = await connect();
    for (const name of ['addClaudeImportFolder', 'constructor', 'toString']) await expect(engine.call(name, [])).rejects.toThrow('知らない求め');
  });

  it('回線が切れても、切れていた間の知らせを続きから受け取る', async () => {
    // 間に中継を挟み、途中で切る
    const { createServer, connect: dial } = await import('node:net');
    const sockets = new Set<import('node:net').Socket>();
    let down = false;
    const relay = createServer((s) => {
      if (down) return void s.destroy();
      const up = dial(port, '127.0.0.1');
      for (const x of [s, up]) {
        sockets.add(x);
        x.on('error', () => undefined);
        x.on('close', () => sockets.delete(x));
      }
      s.pipe(up).pipe(s);
    });
    await new Promise<void>((r) => relay.listen(0, '127.0.0.1', r));
    const relayPort = (relay.address() as import('node:net').AddressInfo).port;
    const a = await connect(`http://127.0.0.1:${relayPort}`);
    expect(a.resets()).toBe(1);
    down = true;
    for (const s of sockets) s.destroy();
    await vi.waitFor(() => expect(a.states.at(-1)?.state).toBe('connecting'));
    server.hub.publish({ kind: 'project', event: { projectId: 'p', event: { type: 'rules_changed' } } });
    down = false;
    await vi.waitFor(() => expect(a.projectEvents).toEqual([{ projectId: 'p', event: { type: 'rules_changed' } }]), { timeout: 8000 });
    expect(a.resets()).toBe(1);
    a.engine.close();
    relay.close();
  });
});
