/**
 * 画面向けの窓口。Electron（IPC）でも、将来の留守番役（Tailscale 経由の通信）でも、同じものを使う。
 * プロジェクトごとのセーブデータ・ロック・定期保存と、スレッドごとのセッションをまとめて持つ。
 */
import { ClaudeCodeSession } from '../agents/claude-code/session.ts';
import type { ContextUsage, PermissionDecision } from '../agents/types.ts';
import { collectEnvSecrets } from '../store/redact.ts';
import { StateStore } from '../store/state-store.ts';
import { type DeviceInfo, type LockStatus, ProjectSync } from '../sync/project-sync.ts';
import type { LogEntry } from '../threads/log.ts';
import {
  type AgentFactory,
  type ThreadEvent,
  ThreadSession,
  type ThreadSessionSettings,
} from '../threads/thread-session.ts';
import { type ThreadMeta, ThreadStore } from '../threads/thread-store.ts';
import { acceptChange, type FileChange, fileDiff, listChanges, revertChange } from './changes.ts';

/** 開いているプロジェクト（GitHub リポジトリ1つ） */
export interface ProjectRef {
  id: string;
  name: string;
  /** この端末でのリポジトリの場所 */
  path: string;
}

/** スレッド一覧の1行 */
export interface ThreadRow {
  id: string;
  title: string;
  status: ThreadMeta['status'];
  parentId?: string;
  branch?: string;
  /** 要約の1行目（今やっていること） */
  now?: string;
  turns: number;
  lastContext?: ContextUsage;
  createdAt: string;
}

/**
 * プロジェクトのロックの見え方。
 * - offline：GitHub と同期できない（この端末だけで作業を続ける）
 * - disabled：端末の情報がなくロックを使わない（テストなど）
 */
export type LockView = LockStatus | { state: 'offline'; message: string } | { state: 'disabled' };

/** 画面に送るイベント（スレッドのイベント＋窓口が足すもの） */
export type HostThreadEvent =
  | ThreadEvent
  /** 作者の発言を受けてから、要約の更新・入れ替えまで含めて終わるまで true */
  | { type: 'busy'; busy: boolean }
  /** 一覧の行が変わった（タイトル・要約の1行目・使用量など） */
  | { type: 'thread_updated'; thread: ThreadRow }
  | { type: 'error'; message: string };

export interface HostEvent {
  projectId: string;
  threadId: string;
  event: HostThreadEvent;
}

/** プロジェクト単位のイベント（ロック・同期） */
export type HostProjectEvent = {
  projectId: string;
  event:
    | { type: 'lock'; lock: LockView }
    | { type: 'sync'; state: 'saving' | 'saved' | 'error'; at: string; message?: string };
};

export interface EngineHostOptions {
  /** MCP サーバー iolite の起動方法 */
  mcpServer: { command: string; args: string[]; env?: Record<string, string> };
  /** 再開パケットなどの一時ファイルの置き場 */
  runtimeDir: string;
  /** この端末。省略するとロックを使わない */
  device?: DeviceInfo;
  /** 定期保存（commit・push）の間隔。既定 3 分 */
  syncIntervalMs?: number;
  /** ロックの生存時刻を更新する間隔。既定 60 秒 */
  heartbeatMs?: number;
  /** 使うモデル（省略時は CLI の既定） */
  model?: string;
  settings?: Partial<ThreadSessionSettings>;
  /** エージェントの起動方法（テスト用に差し替えられる） */
  createAgent?: AgentFactory;
}

export const DEFAULT_THREAD_TITLE = '新しいスレッド';

/** 開いたプロジェクトの状態 */
interface Runtime {
  project: ProjectRef;
  threads: ThreadStore;
  sync?: ProjectSync;
  lock: LockView;
  /** git の操作を1つずつ順番に行うための列 */
  queue: Promise<unknown>;
}

const canWrite = (lock: LockView) => lock.state === 'mine' || lock.state === 'offline' || lock.state === 'disabled';

export class EngineHost {
  readonly #opts: EngineHostOptions;
  readonly #listeners = new Set<(e: HostEvent) => void>();
  readonly #projectListeners = new Set<(e: HostProjectEvent) => void>();
  readonly #runtimes = new Map<string, Promise<Runtime>>();
  /** threadId → セッションとそのプロジェクト */
  readonly #sessions = new Map<string, { projectId: string; session: ThreadSession }>();
  #timers: ReturnType<typeof setInterval>[] = [];

  constructor(options: EngineHostOptions) {
    this.#opts = options;
  }

  on(listener: (e: HostEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  onProject(listener: (e: HostProjectEvent) => void): () => void {
    this.#projectListeners.add(listener);
    return () => this.#projectListeners.delete(listener);
  }

  #emit(projectId: string, threadId: string, event: HostThreadEvent) {
    for (const l of this.#listeners) l({ projectId, threadId, event });
  }

  #emitProject(projectId: string, event: HostProjectEvent['event']) {
    for (const l of this.#projectListeners) l({ projectId, event });
  }

  // ---- プロジェクト・ロック・同期 ----

  /** プロジェクトを開く（初回だけセーブデータを用意し、ロックを取りに行く） */
  #runtime(project: ProjectRef): Promise<Runtime> {
    let p = this.#runtimes.get(project.id);
    if (!p) {
      p = (async () => {
        const store = await StateStore.open({ repoPath: project.path, knownSecrets: collectEnvSecrets(project.path) });
        const rt: Runtime = {
          project,
          threads: new ThreadStore(store),
          sync: this.#opts.device ? new ProjectSync(store, this.#opts.device) : undefined,
          lock: { state: 'disabled' },
          queue: Promise.resolve(),
        };
        if (rt.sync) await this.#setLock(rt, () => rt.sync!.acquire());
        return rt;
      })();
      // 失敗したら次に開き直せるように覚えない
      p.catch(() => this.#runtimes.delete(project.id));
      this.#runtimes.set(project.id, p);
    }
    return p;
  }

  /** git の操作を順番に行う */
  #enqueue<T>(rt: Runtime, job: () => Promise<T>): Promise<T> {
    const next = rt.queue.then(job, job);
    rt.queue = next.catch(() => undefined);
    return next;
  }

  /** ロックの操作をして、結果を覚えて知らせる。同期できなければ offline にする */
  async #setLock(rt: Runtime, op: () => Promise<LockStatus>): Promise<LockView> {
    try {
      rt.lock = await op();
    } catch (err) {
      rt.lock = { state: 'offline', message: (err as Error).message };
    }
    this.#emitProject(rt.project.id, { type: 'lock', lock: rt.lock });
    if (!canWrite(rt.lock)) await this.#closeSessions(rt.project.id);
    return rt.lock;
  }

  async lockStatus(project: ProjectRef): Promise<LockView> {
    return (await this.#runtime(project)).lock;
  }

  /** リモートを取り込んでロックを確かめ直す（使用中の表示を新しくする。空いていれば取る） */
  async refreshLock(project: ProjectRef): Promise<LockView> {
    const rt = await this.#runtime(project);
    if (!rt.sync) return rt.lock;
    return this.#enqueue(rt, () =>
      this.#setLock(rt, async () => {
        const seen = await rt.sync!.inspect();
        return seen.state === 'free' || rt.lock.state === 'offline' ? rt.sync!.acquire() : seen;
      }),
    );
  }

  /** 古いロックを引き取る（新しいロックは引き取らない） */
  async takeOver(project: ProjectRef): Promise<LockView> {
    const rt = await this.#runtime(project);
    if (!rt.sync) return rt.lock;
    return this.#enqueue(rt, () => this.#setLock(rt, () => rt.sync!.acquire({ takeOver: true })));
  }

  /** 保存する（commit・push）。ロックを失っていたら知らせて、そのプロジェクトのセッションを止める */
  async saveProject(project: ProjectRef, message?: string): Promise<void> {
    const rt = await this.#runtime(project);
    await this.#save(rt, message);
  }

  async #save(rt: Runtime, message?: string): Promise<void> {
    if (!canWrite(rt.lock)) return;
    const id = rt.project.id;
    await this.#enqueue(rt, async () => {
      this.#emitProject(id, { type: 'sync', state: 'saving', at: new Date().toISOString() });
      try {
        if (rt.sync) {
          const result = await rt.sync.save(message);
          // 引き取られていれば知らせる。オフラインから戻ってだれも持っていなければ取り直す
          if (rt.lock.state === 'offline' || result.lock.state !== 'mine') {
            await this.#setLock(rt, async () => (result.lock.state === 'free' ? rt.sync!.acquire() : result.lock));
          }
        } else {
          await rt.threads.store.save(message ?? 'Iolite：自動保存');
        }
        this.#emitProject(id, { type: 'sync', state: 'saved', at: new Date().toISOString() });
      } catch (err) {
        this.#emitProject(id, { type: 'sync', state: 'error', at: new Date().toISOString(), message: (err as Error).message });
      }
    });
  }

  async #heartbeat(rt: Runtime): Promise<void> {
    if (rt.lock.state !== 'mine' || !rt.sync) return;
    await this.#enqueue(rt, () => rt.sync!.heartbeat()).catch(() => undefined);
  }

  async #openRuntimes(): Promise<Runtime[]> {
    const all = await Promise.allSettled([...this.#runtimes.values()]);
    return all.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
  }

  /** 生存時刻の更新と定期保存を始める */
  start(): void {
    this.stop();
    const heartbeatMs = this.#opts.heartbeatMs ?? 60_000;
    const syncMs = this.#opts.syncIntervalMs ?? 3 * 60_000;
    this.#timers.push(
      setInterval(() => void this.#openRuntimes().then((rts) => Promise.all(rts.map((rt) => this.#heartbeat(rt)))), heartbeatMs),
      setInterval(() => void this.#openRuntimes().then((rts) => Promise.all(rts.map((rt) => this.#save(rt)))), syncMs),
    );
  }

  stop(): void {
    for (const t of this.#timers) clearInterval(t);
    this.#timers = [];
  }

  /** スリープ前・終了前：セッションを閉じ、保存してからロックを手放す */
  async suspend(): Promise<void> {
    this.stop();
    await this.closeAll();
    for (const rt of await this.#openRuntimes()) {
      await this.#enqueue(rt, async () => {
        try {
          if (rt.sync && rt.lock.state === 'mine') await rt.sync.release();
          else if (canWrite(rt.lock)) await rt.threads.store.save('Iolite：終了時の保存');
        } catch (err) {
          this.#emitProject(rt.project.id, { type: 'sync', state: 'error', at: new Date().toISOString(), message: (err as Error).message });
        }
      });
      if (rt.sync && rt.lock.state === 'mine') rt.lock = { state: 'free' };
    }
  }

  /** スリープから戻ったとき：ロックを取り直して、定期処理を再開する */
  async resume(): Promise<void> {
    for (const rt of await this.#openRuntimes()) {
      if (rt.sync) await this.#enqueue(rt, () => this.#setLock(rt, () => rt.sync!.acquire()));
    }
    this.start();
  }

  /** 終了する */
  async shutdown(): Promise<void> {
    await this.suspend();
  }

  #assertWritable(rt: Runtime): void {
    const lock = rt.lock;
    if (canWrite(lock)) return;
    if (lock.state === 'other') throw new Error(`このプロジェクトは「${lock.lock.deviceName}」で使用中です`);
    throw new Error('このプロジェクトのロックを取れていません。「再確認」を押してください');
  }

  // ---- スレッド ----

  async #row(threads: ThreadStore, meta: ThreadMeta): Promise<ThreadRow> {
    const [state, summary] = await Promise.all([threads.state(meta.id), threads.summary(meta.id)]);
    return {
      id: meta.id,
      title: meta.title,
      status: meta.status,
      parentId: meta.parentId,
      branch: meta.branch,
      now: summary?.now || undefined,
      turns: state.turns,
      lastContext: state.lastContext,
      createdAt: meta.createdAt,
    };
  }

  async listThreads(project: ProjectRef): Promise<ThreadRow[]> {
    const { threads } = await this.#runtime(project);
    const metas = await threads.list();
    const rows = await Promise.all(metas.map((m) => this.#row(threads, m)));
    // 新しいものを上に
    return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async createThread(project: ProjectRef, title = DEFAULT_THREAD_TITLE): Promise<ThreadRow> {
    const rt = await this.#runtime(project);
    this.#assertWritable(rt);
    const meta = await rt.threads.create({ title });
    return this.#row(rt.threads, meta);
  }

  async loadHistory(project: ProjectRef, threadId: string): Promise<LogEntry[]> {
    const { threads } = await this.#runtime(project);
    return threads.readLog(threadId);
  }

  #session(rt: Runtime, threadId: string): ThreadSession {
    const existing = this.#sessions.get(threadId);
    if (existing) return existing.session;
    const { project, threads } = rt;
    const createAgent: AgentFactory =
      this.#opts.createAgent ?? ((launch) => new ClaudeCodeSession({ ...launch, model: this.#opts.model }));
    const session = new ThreadSession({
      threads,
      threadId,
      cwd: project.path,
      projectRoot: project.path,
      mcpServer: this.#opts.mcpServer,
      runtimeDir: this.#opts.runtimeDir,
      settings: this.#opts.settings,
      createAgent,
    });
    session.on((event) => this.#emit(project.id, threadId, event));
    this.#sessions.set(threadId, { projectId: project.id, session });
    return session;
  }

  /** 作者の発言を送る。返答・要約の更新・入れ替えが終わるまで待つ（失敗は error イベントでも伝える） */
  async send(project: ProjectRef, threadId: string, text: string): Promise<void> {
    const rt = await this.#runtime(project);
    const { threads } = rt;
    this.#emit(project.id, threadId, { type: 'busy', busy: true });
    try {
      this.#assertWritable(rt);
      const session = this.#session(rt, threadId);
      // 最初の発言でタイトルを付ける
      const meta = await threads.meta(threadId);
      if (meta && meta.title === DEFAULT_THREAD_TITLE) {
        const firstLine = text.trim().split(/\r?\n/)[0] ?? '';
        meta.title = firstLine.length > 40 ? `${firstLine.slice(0, 40)}…` : firstLine || DEFAULT_THREAD_TITLE;
        await threads.saveMeta(meta);
      }
      await session.send(text);
    } catch (err) {
      this.#emit(project.id, threadId, { type: 'error', message: (err as Error).message });
    } finally {
      const meta = await threads.meta(threadId);
      if (meta) this.#emit(project.id, threadId, { type: 'thread_updated', thread: await this.#row(threads, meta) });
      this.#emit(project.id, threadId, { type: 'busy', busy: false });
    }
  }

  respondPermission(threadId: string, requestId: string, decision: PermissionDecision): void {
    this.#sessions.get(threadId)?.session.respondPermission(requestId, decision);
  }

  async interrupt(threadId: string): Promise<void> {
    await this.#sessions.get(threadId)?.session.interrupt();
  }

  // ---- 差分パネル（作業場所がまだないので、今はプロジェクトのルートで見る。ステップ8で worktree に切り替える） ----

  listChanges(project: ProjectRef): Promise<FileChange[]> {
    return listChanges(project.path);
  }

  fileDiff(project: ProjectRef, file: string): Promise<string> {
    return fileDiff(project.path, file);
  }

  acceptChange(project: ProjectRef, file: string): Promise<void> {
    return acceptChange(project.path, file);
  }

  revertChange(project: ProjectRef, file: string): Promise<void> {
    return revertChange(project.path, file);
  }

  async #closeSessions(projectId: string): Promise<void> {
    const closing: Promise<void>[] = [];
    for (const [threadId, entry] of this.#sessions) {
      if (entry.projectId !== projectId) continue;
      this.#sessions.delete(threadId);
      closing.push(entry.session.close());
    }
    await Promise.all(closing);
  }

  /** すべてのセッションを閉じる */
  async closeAll(): Promise<void> {
    const sessions = [...this.#sessions.values()];
    this.#sessions.clear();
    await Promise.all(sessions.map((s) => s.session.close()));
  }
}
