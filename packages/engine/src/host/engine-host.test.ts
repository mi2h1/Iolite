import { mkdtempSync, rmSync } from 'node:fs';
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
});
