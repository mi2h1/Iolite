import type {
  FileChange,
  HostEvent,
  HostProjectEvent,
  LockView,
  LogEntry,
  PermissionDecision,
  ProjectRef,
  RateLimitWindow,
  ThreadRow,
} from '@iolite/engine';

export type {
  FileChange,
  HostEvent,
  HostProjectEvent,
  LockView,
  LogEntry,
  PermissionDecision,
  ProjectRef,
  RateLimitWindow,
  ThreadRow,
};

/** アプリの中のターミナル1つ（中身は端末ローカル。セーブデータには入れない） */
export interface TerminalInfo {
  id: string;
  /** 表示名（シェルの名前） */
  title: string;
  cwd: string;
}

/** ターミナルからのイベント */
export type TerminalEvent = { type: 'data'; id: string; data: string } | { type: 'exit'; id: string; exitCode: number };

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

  // ---- ロックと同期 ----
  /** プロジェクトのロックの状態（初めて開くときはロックを取りに行く） */
  lockStatus(projectId: string): Promise<LockView>;
  /** リモートを取り込んでロックを確かめ直す（空いていれば取る） */
  refreshLock(projectId: string): Promise<LockView>;
  /** 古いロックを引き取る */
  takeOver(projectId: string): Promise<LockView>;
  /** 今すぐ保存する（commit・push） */
  saveNow(projectId: string): Promise<void>;
  /** プロジェクト単位のイベント（ロック・同期）を受け取る */
  onProjectEvent(listener: (event: HostProjectEvent) => void): () => void;

  // ---- 差分パネル ----
  listChanges(projectId: string): Promise<FileChange[]>;
  fileDiff(projectId: string, path: string): Promise<string>;
  acceptChange(projectId: string, path: string): Promise<void>;
  /** 最後のコミットの状態に戻す（元に戻せない。画面側で確認してから呼ぶ） */
  revertChange(projectId: string, path: string): Promise<void>;

  // ---- ターミナル（使えない環境では undefined） ----
  terminal?: {
    create(projectId: string, cols: number, rows: number): Promise<TerminalInfo>;
    write(id: string, data: string): void;
    resize(id: string, cols: number, rows: number): void;
    kill(id: string): void;
    onEvent(listener: (event: TerminalEvent) => void): () => void;
  };
}
