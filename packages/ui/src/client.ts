import type {
  HostEvent,
  LogEntry,
  PermissionDecision,
  ProjectRef,
  RateLimitWindow,
  ThreadRow,
} from '@iolite/engine';

export type { HostEvent, LogEntry, PermissionDecision, ProjectRef, RateLimitWindow, ThreadRow };

/**
 * 画面からエンジンへの窓口。Electron では preload の IPC、スマホ用 PWA では通信で実装する。
 * 画面はこの形だけを知っていればよい。
 */
export interface IoliteClient {
  /** 画面の下に出す実行環境の説明 */
  readonly runtimeLabel: string;
  listProjects(): Promise<ProjectRef[]>;
  /** フォルダを選んでプロジェクトを追加する。取り消されたら undefined */
  addProject(): Promise<ProjectRef | undefined>;
  listThreads(projectId: string): Promise<ThreadRow[]>;
  createThread(projectId: string): Promise<ThreadRow>;
  loadHistory(projectId: string, threadId: string): Promise<LogEntry[]>;
  /** 作者の発言を送る。返答が終わるまで待つ */
  send(projectId: string, threadId: string, text: string): Promise<void>;
  respondPermission(threadId: string, requestId: string, decision: PermissionDecision): Promise<void>;
  interrupt(threadId: string): Promise<void>;
  /** エンジンからのイベントを受け取る。戻り値の関数で受け取りをやめる */
  onEvent(listener: (event: HostEvent) => void): () => void;
}
