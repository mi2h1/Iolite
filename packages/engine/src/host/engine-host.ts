/**
 * 画面向けの窓口。Electron（IPC）でも、将来の留守番役（Tailscale 経由の通信）でも、同じものを使う。
 * プロジェクトごとのセーブデータと、スレッドごとのセッションをまとめて持つ。
 */
import { ClaudeCodeSession } from '../agents/claude-code/session.ts';
import type { ContextUsage, PermissionDecision } from '../agents/types.ts';
import { collectEnvSecrets } from '../store/redact.ts';
import { StateStore } from '../store/state-store.ts';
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

export interface EngineHostOptions {
  /** MCP サーバー iolite の起動方法 */
  mcpServer: { command: string; args: string[]; env?: Record<string, string> };
  /** 再開パケットなどの一時ファイルの置き場 */
  runtimeDir: string;
  /** 使うモデル（省略時は CLI の既定） */
  model?: string;
  settings?: Partial<ThreadSessionSettings>;
  /** エージェントの起動方法（テスト用に差し替えられる） */
  createAgent?: AgentFactory;
}

export const DEFAULT_THREAD_TITLE = '新しいスレッド';

export class EngineHost {
  readonly #opts: EngineHostOptions;
  readonly #listeners = new Set<(e: HostEvent) => void>();
  readonly #stores = new Map<string, Promise<ThreadStore>>();
  readonly #sessions = new Map<string, ThreadSession>();

  constructor(options: EngineHostOptions) {
    this.#opts = options;
  }

  on(listener: (e: HostEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #emit(projectId: string, threadId: string, event: HostThreadEvent) {
    for (const l of this.#listeners) l({ projectId, threadId, event });
  }

  /** プロジェクトのセーブデータを開く（初回だけ git の準備をする） */
  #threads(project: ProjectRef): Promise<ThreadStore> {
    let p = this.#stores.get(project.path);
    if (!p) {
      p = StateStore.open({ repoPath: project.path, knownSecrets: collectEnvSecrets(project.path) }).then(
        (store) => new ThreadStore(store),
      );
      // 失敗したら次に開き直せるように覚えない
      p.catch(() => this.#stores.delete(project.path));
      this.#stores.set(project.path, p);
    }
    return p;
  }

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
    const threads = await this.#threads(project);
    const metas = await threads.list();
    const rows = await Promise.all(metas.map((m) => this.#row(threads, m)));
    // 新しいものを上に
    return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async createThread(project: ProjectRef, title = DEFAULT_THREAD_TITLE): Promise<ThreadRow> {
    const threads = await this.#threads(project);
    const meta = await threads.create({ title });
    return this.#row(threads, meta);
  }

  async loadHistory(project: ProjectRef, threadId: string): Promise<LogEntry[]> {
    const threads = await this.#threads(project);
    return threads.readLog(threadId);
  }

  async #session(project: ProjectRef, threadId: string): Promise<ThreadSession> {
    const existing = this.#sessions.get(threadId);
    if (existing) return existing;
    const threads = await this.#threads(project);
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
    this.#sessions.set(threadId, session);
    return session;
  }

  /** 作者の発言を送る。返答・要約の更新・入れ替えが終わるまで待つ（失敗は error イベントでも伝える） */
  async send(project: ProjectRef, threadId: string, text: string): Promise<void> {
    const threads = await this.#threads(project);
    const session = await this.#session(project, threadId);
    this.#emit(project.id, threadId, { type: 'busy', busy: true });
    try {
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
    this.#sessions.get(threadId)?.respondPermission(requestId, decision);
  }

  async interrupt(threadId: string): Promise<void> {
    await this.#sessions.get(threadId)?.interrupt();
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

  /** すべてのセッションを閉じる（アプリの終了時） */
  async closeAll(): Promise<void> {
    const sessions = [...this.#sessions.values()];
    this.#sessions.clear();
    await Promise.all(sessions.map((s) => s.close()));
  }
}
