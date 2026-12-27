import type {
  AgentAuthStatus,
  AgentKind,
  AgyModelInfo,
  AgyUsageGroup,
  ClaudeImportGroup,
  ClaudeModelInfo,
  CliVersionInfo,
  CopyProgress,
  RuleScope,
  RulesView,
  FolderHead,
  FolderInfo,
  NewProjectOptions,
  TaskFolderInfo,
  SetupMode,
  SetupTools,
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
  RelocateItem,
  RateLimitWindow,
  RunSettings,
  ThreadRow,
} from '@iolite/engine';

export type {
  AgentAuthStatus,
  AgentKind,
  AgyModelInfo,
  AgyUsageGroup,
  ClaudeImportGroup,
  ClaudeModelInfo,
  CliVersionInfo,
  CopyProgress,
  RuleScope,
  RulesView,
  FolderHead,
  FolderInfo,
  NewProjectOptions,
  TaskFolderInfo,
  SetupMode,
  SetupTools,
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
  RelocateItem,
  RateLimitWindow,
  RunSettings,
  ThreadRow,
};

/** ターミナルを開いてすぐ行う、決まった手順（projectId を '' にすると作業フォルダで開く） */
export type TerminalRun = 'claude-login' | 'agy-login' | 'gh-login';

/** アプリの中のターミナル1つ（中身は端末ローカル。セーブデータには入れない） */
/** 閉じるボタンを押したときの動き（quit は終了、tray は通知領域に残す） */
export type CloseAction = 'quit' | 'tray';

export type ThemeName = 'system' | 'dark' | 'light' | 'black';

/** アーカイブしたスレッドの一覧の1行 */
export interface ArchivedThread {
  projectId: string;
  projectName: string;
  thread: ThreadRow;
}

/** スレッドの作業フォルダの候補 */
export interface ThreadFolderOption {
  path: string;
  name: string;
  branch?: string;
  /** プロジェクトのフォルダ */
  root: boolean;
}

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

/** 初期設定（ウィザード）で見せる状態 */
export interface SetupStatus {
  /** 作業フォルダ（iolite-home）がまだない */
  needed: boolean;
  /** いまの作業フォルダ */
  base: string;
  /** 既定の作業フォルダ（ドキュメント/Iolite） */
  defaultBase: string;
  tools: SetupTools;
  /** GitHub にある自分の iolite-home（ほかの端末ですでに使っている） */
  remoteHome?: string;
}

/** チャットの中のリンクが指しているもの */
export interface LinkInfo {
  kind: 'web' | 'local' | 'file' | 'other';
  href: string;
  url?: string;
  path?: string;
  relative?: string;
  line?: number;
  exists?: boolean;
  isDir?: boolean;
}

/** ブラウザペインの、いま開いているページの様子 */
export interface PreviewState {
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

export type ViewportPreset = 'desktop' | 'tablet' | 'mobile';

/** ブラウザペイン全体の様子（タブ・画面の大きさ・ダーク／ライト） */
export interface PreviewPaneState {
  tabs: { id: string; title: string; url: string; loading: boolean; active: boolean }[];
  active?: PreviewState & { id: string };
  preset: ViewportPreset;
  colorScheme?: 'light' | 'dark';
  /** 音を消しているか */
  muted?: boolean;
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

/** サーバーモード（常時起動サーバーのエンジンを使う）の状態 */
export interface ServerState {
  /** サーバーモードか（オフなら、この端末の中のエンジンを使う） */
  enabled: boolean;
  url: string;
  /** 合言葉を保存してあるか（合言葉そのものは画面に渡さない） */
  hasToken: boolean;
  connection:
    | { state: 'connecting'; message?: string }
    | { state: 'connected'; name: string }
    | { state: 'refused'; message: string };
}

/** 上の帯のメニューから行うアプリの操作（デスクトップ版だけ） */
export type AppCommand = 'reload' | 'devtools' | 'zoom-in' | 'zoom-out' | 'zoom-reset' | 'fullscreen' | 'quit';

/** ターミナルからのイベント */
export type TerminalEvent = { type: 'data'; id: string; data: string } | { type: 'exit'; id: string; exitCode: number };

/**
 * 画面からエンジンへの窓口。Electron では preload の IPC、スマホ用 PWA では通信で実装する。
 * 画面はこの形だけを知っていればよい。
 */
/** Iolite のフォルダの新しい場所と、一緒に移せるもの */
export interface FolderChangePlan {
  base: string;
  items: Pick<RelocateItem, 'id' | 'kind' | 'name' | 'from' | 'selected' | 'blocked'>[];
  /** この場所にできない理由 */
  problem?: string;
}

export interface IoliteClient {
  /** 実行環境の説明（「Iolite について」に出す） */
  readonly runtimeLabel: string;
  /** 動いている OS（win32 / darwin / linux）。タイトルバーの余白の調整に使う */
  readonly platform?: string;
  /** アプリの操作（再読み込み・拡大など）。使えない環境では undefined */
  appCommand?(command: AppCommand): void;
  /** アプリの名前と版（開発版は Iolite Dev） */
  appInfo?(): Promise<{ name: string; version: string; dev: boolean }>;
  /** エージェント（Claude Code CLI）のログイン状態。取れない環境では undefined */
  agentStatus?(): Promise<AgentAuthStatus>;
  /** 利用上限（5時間・7日の枠）。メッセージを送らずに取る */
  agentUsage?(): Promise<RateLimitWindow[]>;
  /** モデルの一覧（表示名にバージョンが付く。新しいモデルが出て CLI が更新されれば変わる） */
  agentModels?(): Promise<ClaudeModelInfo[]>;
  /** 決まり（共通ルール・プロジェクトの決まりごと）と、エージェントからの提案 */
  rules?: {
    get(projectId: string): Promise<RulesView>;
    save(projectId: string, scope: RuleScope, text: string): Promise<void>;
    answer(projectId: string, id: string, accept: boolean, rule?: string): Promise<void>;
  };
  /** Claude Code CLI の新しい版の確認と更新（agy は自分で更新するので扱わない） */
  cli?: {
    check(): Promise<CliVersionInfo>;
    update(): Promise<CliVersionInfo>;
  };
  /** サービスごとのログインの状態（Claude Code はメールアドレスも。表示だけに使う） */
  agentStatuses?(): Promise<{ claude: AgentAuthStatus; antigravity: AgentAuthStatus }>;
  /** Antigravity の利用上限（Gemini と「Claude・GPT」の枠ごと） */
  agyUsage?(): Promise<AgyUsageGroup[]>;
  /** Antigravity のモデルの一覧 */
  agyModels?(): Promise<AgyModelInfo[]>;
  /** スレッドのエージェントを切り替える（会話があれば、引き継いだ新しいスレッドを作って返す） */
  switchAgent?(projectId: string, threadId: string, agent: AgentKind): Promise<ThreadRow>;
  /** 画面のテーマ（system は OS に合わせる。black は真っ黒）。端末ごとに覚える */
  theme?: {
    get(): Promise<ThemeName>;
    set(theme: ThemeName): Promise<void>;
  };
  /** 閉じるボタンを押したときの動き（選べない環境では undefined）。端末ごとに覚える */
  closeAction?: {
    get(): Promise<CloseAction>;
    set(action: CloseAction): Promise<void>;
  };
  /** いまサーバーモードで動いている（フォルダの選択やターミナルなど、端末の中の機能は使えない） */
  readonly serverMode?: boolean;
  /** サーバーモードの設定と状態（使えない環境では undefined） */
  server?: {
    state(): Promise<ServerState>;
    /** 保存して切り替える（画面は読み直される）。token を省くと、保存してあるものを使う */
    save(options: { enabled: boolean; url?: string; token?: string }): Promise<void>;
    onChange(listener: (state: ServerState) => void): () => void;
    /** 切れていた間の知らせを受け取れなかった（画面を読み直す） */
    onReset(listener: () => void): () => void;
  };
  /**
   * 会話の全体と返答の途中経過を、resync のイベントで届けてもらう（サーバーモード）。
   * 使わない環境では false を返すので、loadHistory で読む
   */
  openThread?(projectId: string, threadId: string): Promise<boolean>;
  /** リポジトリを clone してプロジェクトにする（サーバーモードで使う） */
  cloneProject?(url: string): Promise<ProjectListing>;
  /** アイデアを先頭にしたプロジェクト一覧 */
  listProjects(): Promise<ProjectListing[]>;
  /** フォルダを選んでプロジェクトを追加する。取り消されたら undefined */
  addProject(): Promise<ProjectListing | undefined>;
  /** pickProjectFolder('existing') で選んだフォルダを追加する。copy なら、Iolite のフォルダに写して使う */
  addProjectAt?(folder: string, copy: boolean): Promise<ProjectListing>;
  /** Iolite のフォルダ（使えない環境では undefined） */
  ioliteFolder?: {
    state(): Promise<{ base: string; projects: string; tasks: string }>;
    /** 新しい場所を選ぶ。取り消されたら undefined */
    pick(): Promise<FolderChangePlan | undefined>;
    /** 場所を変える。items に入れたものは一緒に移す。left は、ごみ箱へ移せずに残った元のフォルダ */
    apply(base: string, items: string[]): Promise<{ left: string[] }>;
    /** 移している途中なら中止する（フォルダは元のまま） */
    cancel(): void;
    onProgress(listener: (p: CopyProgress) => void): () => void;
  };
  /** 初期設定（使えない環境では undefined） */
  setup?: {
    status(): Promise<SetupStatus>;
    /** 初期設定がまだか（作業フォルダがない） */
    needed(): Promise<boolean>;
    /** その作業フォルダに iolite-home があるか */
    inspect(base: string): Promise<{ hasHome: boolean }>;
    pickFolder(): Promise<string | undefined>;
    /** 作業フォルダを用意して使い始める（エンジンも作り直す） */
    apply(options: { base: string; mode: SetupMode; github?: boolean }): Promise<{ home: string }>;
  };
  /** チャットの中のリンク（使えない環境では undefined） */
  links?: {
    /** スレッドの作業フォルダを基準に解釈する */
    resolve(projectId: string, threadId: string | undefined, href: string): Promise<LinkInfo>;
    /** pane：ブラウザペイン（localhost・ファイル）／external：既定のブラウザ／app：既定のアプリ */
    open(projectId: string, threadId: string | undefined, href: string, how?: 'pane' | 'external' | 'app'): Promise<void>;
    /** エクスプローラー（Finder）で表示する */
    reveal(projectId: string, threadId: string | undefined, href: string): Promise<void>;
    copy(text: string): void;
  };
  /** ブラウザペイン（使えない環境では undefined） */
  preview?: {
    /** ペインを出す場所（画面の px）。null で隠す */
    setBounds(bounds: { x: number; y: number; width: number; height: number } | null): void;
    open(target: string): Promise<PreviewState>;
    state(): Promise<PreviewPaneState>;
    nav(action: 'back' | 'forward' | 'reload' | 'devtools'): void;
    /** タブ：新しく開く・切り替える・閉じる */
    tab(action: 'new' | 'select' | 'close', tabId?: string): Promise<PreviewPaneState>;
    /** 画面の大きさ（デスクトップ・タブレット・スマホ）と、ダーク／ライト（auto で元に戻す） */
    resize(preset?: ViewportPreset, colorScheme?: 'light' | 'dark' | 'auto'): Promise<PreviewPaneState>;
    /** 音を消す・戻す（全部のタブに効く。端末に覚えておく） */
    mute(muted: boolean): Promise<PreviewPaneState>;
    /** いまの画面を画像（data URL）で取る（ペンで書き込むため） */
    capture(): Promise<string>;
    onState(listener: (state: PreviewPaneState) => void): () => void;
    /** Claude がペインを開いた（右のパネルのブラウザのタブを出す） */
    onShow(listener: () => void): () => void;
  };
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
    /**
     * 選んだセッションをスレッドとして取り込む。memory なら、メモリーをプロジェクトのメモに写す。
     * orient なら、取り込んだあとに状況を整理させる最初の1通を、1つずつ順に送る
     */
    run(projectId: string, sessionIds: string[], memory: boolean, orient?: boolean): Promise<ThreadRow[]>;
    /** 一覧に出たフォルダをプロジェクトとして追加する */
    addFolder(folder: string, copy: boolean): Promise<ProjectListing>;
  };
  listThreads(projectId: string): Promise<ThreadRow[]>;
  createThread(projectId: string): Promise<ThreadRow>;
  /** 名前と作業フォルダを決めて、タスクを始める（folder を省くと、名前のフォルダを新しく作る） */
  createTask?(options: { name: string; folder?: string }): Promise<ThreadRow>;
  /** プロジェクトのフォルダの位置（ブランチに乗っていなければ、同じコミットを指すブランチと detached） */
  currentBranch?(projectId: string): Promise<FolderHead>;
  /** プロジェクトのフォルダのブランチを切り替える（コミットしていない変更があれば断る）。切り替えたあとのブランチを返す */
  switchBranch?(projectId: string, branch: string): Promise<string | undefined>;
  /** プロジェクトの手元のブランチ（最近コミットした順）と、フォルダのいまのブランチ */
  listBranches?(projectId: string, threadId?: string): Promise<{ branches: string[]; current?: string }>;
  /** タスクの作業フォルダの様子（まだ決まっていなければ undefined） */
  taskFolder?(threadId: string): Promise<TaskFolderInfo | undefined>;
  /** スレッドの作業ブランチを変える（switchFolder ならフォルダも切り替える。切り替えられなければ switchError） */
  setWorkBranch?(
    projectId: string,
    threadId: string,
    branch: string,
    switchFolder: boolean,
  ): Promise<{ thread: ThreadRow; current?: string; switchError?: string }>;
  /** スレッドの作業フォルダに選べるフォルダ（プロジェクトのフォルダと、同じリポジトリのほかの worktree） */
  listFolders?(projectId: string): Promise<ThreadFolderOption[]>;
  /** スレッドの作業フォルダを変える（folder を省くとプロジェクトのフォルダに戻す。タスクは pickProjectFolder('task') で選んだもの） */
  setThreadFolder?(projectId: string, threadId: string, folder?: string): Promise<ThreadRow>;
  /** スレッドの名前を変える */
  renameThread(projectId: string, threadId: string, title: string): Promise<ThreadRow>;
  /** スレッドをアーカイブする（archived: false で戻す） */
  archiveThread?(projectId: string, threadId: string, archived: boolean): Promise<ThreadRow>;
  /** スレッドの親を決める（parentId を省くと親なし。親は同じプロジェクトのスレッドだけ） */
  setThreadParent?(projectId: string, threadId: string, parentId?: string): Promise<ThreadRow>;
  /** アーカイブしたスレッド（全プロジェクト。新しい順） */
  listArchived?(): Promise<ArchivedThread[]>;
  /** スレッドを削除する（作業場所のブランチは残る） */
  deleteThread(projectId: string, threadId: string): Promise<void>;
  loadHistory(projectId: string, threadId: string): Promise<LogEntry[]>;
  /** 図・デザイン案を映す枠の土台の場所（使えない環境では undefined） */
  visualFrameUrl?: string;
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
    /** ファイルの場所から添付する（チャットのリンクを添付するときなど） */
    fromPath(path: string): Promise<StagedAttachment>;
  };
  respondPermission(threadId: string, requestId: string, decision: PermissionDecision): Promise<void>;
  /** 返答を止める。まだ取り込まれていない追記は取り下げ、その文を返す */
  interrupt(threadId: string): Promise<string[]>;
  /** いまの作業を止めて、送信待ちの追記をすぐに読ませる（止められないときは false） */
  sendQueuedNow?(threadId: string): Promise<boolean>;
  /** 返答の途中に送った追記を取り下げる（もう取り込まれていたら cancelled: false） */
  cancelQueued?(threadId: string, id: string): Promise<{ cancelled: boolean; text?: string }>;
  /** 権限のモード・モデル・思考の量を変える（モードは返答中でもすぐ効く） */
  setRunSettings(projectId: string, threadId: string, patch: Partial<RunSettings>): Promise<RunSettings>;
  /** エンジンからのイベントを受け取る。戻り値の関数で受け取りをやめる */
  onEvent(listener: (event: HostEvent) => void): () => void;

  // ---- 作業場所 ----
  /** 「ここで実装を始める」：スレッドに作業場所（ブランチと worktree）を付ける */
  startImplementation(projectId: string, threadId: string): Promise<ThreadRow>;
  /** 新しいプロジェクトを作る（リポジトリでないフォルダなら初期化する） */
  createProject?(options: NewProjectOptions): Promise<ProjectListing>;
  /** アイデア・タスクのスレッドをプロジェクトにして、スレッドを移す */
  createProjectFromInbox(
    threadId: string,
    options: NewProjectOptions,
  ): Promise<{ project: ProjectListing; thread: ThreadRow }>;
  /** プロジェクトにするフォルダ（existing）・新しいフォルダを作る場所（parent）・タスクの作業フォルダ（task）を選ぶ。取り消されたら undefined */
  pickProjectFolder?(purpose: 'existing' | 'parent' | 'task'): Promise<FolderInfo | undefined>;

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
    create(
      projectId: string,
      cols: number,
      rows: number,
      threadId?: string,
      run?: TerminalRun,
    ): Promise<TerminalInfo>;
    write(id: string, data: string): void;
    resize(id: string, cols: number, rows: number): void;
    kill(id: string): void;
    onEvent(listener: (event: TerminalEvent) => void): () => void;
  };
}
