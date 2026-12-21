import type {
  AgentAuthStatus,
  ClaudeImportGroup,
  Effort,
  FileChange,
  HostEvent,
  HostProjectEvent,
  LockView,
  LogEntry,
  PermissionDecision,
  PermissionMode,
  ProjectListing,
  ProjectRef,
  RateLimitWindow,
  RunSettings,
  ThreadRow,
} from '@iolite/engine';

export type {
  AgentAuthStatus,
  ClaudeImportGroup,
  Effort,
  FileChange,
  HostEvent,
  HostProjectEvent,
  LockView,
  LogEntry,
  PermissionDecision,
  PermissionMode,
  ProjectListing,
  ProjectRef,
  RateLimitWindow,
  RunSettings,
  ThreadRow,
};

/** アプリの中のターミナル1つ（中身は端末ローカル。セーブデータには入れない） */
export interface TerminalInfo {
  id: string;
  /** 表示名（シェルの名前） */
  title: string;
  cwd: string;
}

/** 送る前に用意した添付（中身は端末ローカル。画面には ID とプレビューだけ） */
export interface StagedAttachment {
  id: string;
  name: string;
  kind: 'image' | 'file';
  size: number;
  /** 画像の小さなプレビュー（data URL） */
  preview?: string;
}

/** アプリの更新の状態 */
export type UpdateState =
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'latest'; version: string; checkedAt: string }
  | { state: 'downloading'; version: string; percent: number }
  /** 落とし終わった。再起動するか、次に終了したときに当たる */
  | { state: 'ready'; version: string }
  | { state: 'error'; message: string }
  /** 開発版など、更新を確かめない */
  | { state: 'unavailable'; message: string };

/** 上の帯のメニューから行うアプリの操作（デスクトップ版だけ） */
export type AppCommand = 'reload' | 'devtools' | 'zoom-in' | 'zoom-out' | 'zoom-reset' | 'fullscreen';

/** ターミナルからのイベント */
export type TerminalEvent = { type: 'data'; id: string; data: string } | { type: 'exit'; id: string; exitCode: number };

/**
 * 画面からエンジンへの窓口。Electron では preload の IPC、スマホ用 PWA では通信で実装する。
 * 画面はこの形だけを知っていればよい。
 */
export interface IoliteClient {
  /** 実行環境の説明（「Iolite について」に出す） */
  readonly runtimeLabel: string;
  /** 動いている OS（win32 / darwin / linux）。タイトルバーの余白の調整に使う */
  readonly platform?: string;
  /** アプリの操作（再読み込み・拡大など）。使えない環境では undefined */
  appCommand?(command: AppCommand): void;
  /** エージェント（Claude Code CLI）のログイン状態。取れない環境では undefined */
  agentStatus?(): Promise<AgentAuthStatus>;
  /** 受付箱を先頭にしたプロジェクト一覧 */
  listProjects(): Promise<ProjectListing[]>;
  /** フォルダを選んでプロジェクトを追加する。取り消されたら undefined */
  addProject(): Promise<ProjectListing | undefined>;
  /** アプリの更新（使えない環境では undefined） */
  updates?: {
    state(): Promise<UpdateState>;
    /** いますぐ確かめる */
    check(): Promise<void>;
    /** 再起動して更新を当てる */
    install(): void;
    onChange(listener: (state: UpdateState) => void): () => void;
  };
  /** Claude（デスクトップアプリなど）のセッションの取り込み（使えない環境では undefined） */
  claudeImport?: {
    /** この端末のセッションを、作業フォルダごとに読む */
    list(): Promise<ClaudeImportGroup[]>;
    /** 選んだセッションをスレッドとして取り込む。memory なら、メモリーをプロジェクトのメモに写す */
    run(projectId: string, sessionIds: string[], memory: boolean): Promise<ThreadRow[]>;
    /** 一覧に出たフォルダをプロジェクトとして追加する */
    addFolder(folder: string): Promise<ProjectListing>;
  };
  listThreads(projectId: string): Promise<ThreadRow[]>;
  createThread(projectId: string): Promise<ThreadRow>;
  loadHistory(projectId: string, threadId: string): Promise<LogEntry[]>;
  /** 作者の発言を送る。返答が終わるまで待つ */
  send(projectId: string, threadId: string, text: string, attachmentIds?: string[]): Promise<void>;
  /** 添付の用意（使えない環境では undefined） */
  attachments?: {
    /** ファイルを選んで添付する */
    pick(): Promise<StagedAttachment[]>;
    /** 貼り付け・ドロップされたファイルを添付する */
    fromFiles(files: File[]): Promise<StagedAttachment[]>;
    /** 添付を取り消す */
    discard(id: string): Promise<void>;
  };
  respondPermission(threadId: string, requestId: string, decision: PermissionDecision): Promise<void>;
  interrupt(threadId: string): Promise<void>;
  /** 権限のモード・モデル・思考の量を変える（モードは返答中でもすぐ効く） */
  setRunSettings(projectId: string, threadId: string, patch: Partial<RunSettings>): Promise<RunSettings>;
  /** エンジンからのイベントを受け取る。戻り値の関数で受け取りをやめる */
  onEvent(listener: (event: HostEvent) => void): () => void;

  // ---- 作業場所 ----
  /** 「ここで実装を始める」：スレッドに作業場所（ブランチと worktree）を付ける */
  startImplementation(projectId: string, threadId: string): Promise<ThreadRow>;
  /** 受付箱のスレッドから新しいプロジェクトを作り、スレッドを移して実装を始める */
  createProjectFromInbox(
    threadId: string,
    options: { name: string; github: boolean },
  ): Promise<{ project: ProjectListing; thread: ThreadRow }>;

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

  // ---- 差分パネル（threadId を渡すと、そのスレッドの作業場所で見る） ----
  listChanges(projectId: string, threadId?: string): Promise<FileChange[]>;
  fileDiff(projectId: string, path: string, threadId?: string): Promise<string>;
  acceptChange(projectId: string, path: string, threadId?: string): Promise<void>;
  /** 最後のコミットの状態に戻す（元に戻せない。画面側で確認してから呼ぶ） */
  revertChange(projectId: string, path: string, threadId?: string): Promise<void>;

  // ---- ターミナル（使えない環境では undefined） ----
  terminal?: {
    /**
     * threadId を渡すと、そのスレッドの作業場所で開く。
     * run に 'claude-login' を渡すと、開いてすぐ Claude Code CLI のログインを始める
     */
    create(projectId: string, cols: number, rows: number, threadId?: string, run?: 'claude-login'): Promise<TerminalInfo>;
    write(id: string, data: string): void;
    resize(id: string, cols: number, rows: number): void;
    kill(id: string): void;
    onEvent(listener: (event: TerminalEvent) => void): () => void;
  };
}
