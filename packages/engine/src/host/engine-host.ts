/**
 * 画面向けの窓口。Electron（IPC）でも、将来の留守番役（Tailscale 経由の通信）でも、同じものを使う。
 * プロジェクトごとのセーブデータ・ロック・定期保存と、スレッドごとのセッションをまとめて持つ。
 */
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type AgentAuthStatus, claudeAuthStatus } from '../agents/claude-code/auth.ts';
import { fetchClaudeUsage } from '../agents/claude-code/usage.ts';
import { checkClaudeCli, type CliVersionInfo, updateClaudeCli } from '../agents/claude-code/cli-update.ts';
import { AntigravitySession } from '../agents/antigravity/session.ts';
import { agyAuthStatus, type AgyModelInfo, type AgyUsageGroup, fetchAgyModels, fetchAgyUsage } from '../agents/antigravity/status.ts';
import { type AgentKind, type BackgroundTask, type RateLimitWindow, runForSwitch } from '../agents/types.ts';
import { formatPlan, type Plan } from '../threads/plan.ts';
import { renderSummary } from '../threads/summary.ts';
import {
  type ClaudeSessionInfo,
  hasImportedMemory,
  mergeMemoryIntoNotes,
  readClaudeMemory,
  scanClaudeSessions,
  claudeStoreDirFor,
} from '../import/claude-sessions.ts';
import { ClaudeCodeSession } from '../agents/claude-code/session.ts';
import {
  type Attachment,
  type ContextUsage,
  DEFAULT_RUN_SETTINGS,
  normalizeRunSettings,
  type PermissionDecision,
  type RunSettings,
} from '../agents/types.ts';
import { git, runGit } from '../store/git.ts';
import { collectEnvSecrets } from '../store/redact.ts';
import { StateStore } from '../store/state-store.ts';
import { type DeviceInfo, type LockStatus, ProjectSync } from '../sync/project-sync.ts';
import { formatLog, lastTurns, type LogEntry } from '../threads/log.ts';
import {
  type AgentFactory,
  type ThreadEvent,
  ThreadSession,
  type ThreadSessionSettings,
} from '../threads/thread-session.ts';
import { type ThreadMeta, ThreadStore } from '../threads/thread-store.ts';
import {
  applyRule,
  newProposal,
  noteSections,
  readNotes,
  RULE_LABELS,
  ruleLimitProblem,
  type RuleProposal,
  type Rules,
  type RuleScope,
} from '../threads/rules.ts';
import {
  cloneRepository,
  createRepository,
  initRepository,
  type FolderInfo,
  inspectFolder,
  publishRepository,
  validateBranchName,
  validateProjectName,
} from '../workspace/new-project.ts';
import {
  copyClaudeMemory,
  copyFolders,
  ideasBase,
  projectsBase,
  relativeInside,
  type FolderMove,
  type RelocateSource,
} from '../workspace/relocate.ts';
import { copyTaskFiles, createNamedTaskFolder, createTaskFolder, isGitFolder, isInside, switchFolderBranch, taskBase } from '../workspace/tasks.ts';
import { INBOX_ID, originUrl, projectIdFor, type ProjectListing, TASKS_ID, Workspace } from '../workspace/workspace.ts';
import { ensureWorktree, pushThreadBranches } from '../workspace/worktrees.ts';
import { acceptChange, type FileChange, fileDiff, listChanges, revertChange } from './changes.ts';

/** 開いているプロジェクト（GitHub リポジトリ1つ）。アイデアとタスクもこの形で扱う */
export interface ProjectRef {
  id: string;
  name: string;
  /** この端末でのリポジトリの場所（アイデアなら iolite-home、タスクなら記録の置き場） */
  path: string;
  kind?: 'inbox' | 'task' | 'project';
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
  /** 最後に動いた時刻（state.json の更新時刻） */
  updatedAt?: string;
  /** 権限のモード・モデル・思考の量 */
  run: RunSettings;
  /** Claude のセッションから取り込んだなら、その ID */
  importedFrom?: string;
  /** プロジェクトのフォルダで作業するスレッドの作業ブランチ */
  workBranch?: string;
  /** マージ済みのため作業ブランチを移したお知らせ */
  branchMoved?: { from: string; to: string };
  /** やることリスト（update_plan で立てたもの） */
  plan?: Plan;
  /** 担当するエージェント */
  agent: AgentKind;
  /** プロジェクトのフォルダの代わりに作業しているフォルダ（同じリポジトリの別の worktree）と、その位置 */
  folder?: { path: string; name: string; head: FolderHead; /** タスクのフォルダが git リポジトリか */ isRepo?: boolean; /** フォルダが見つからない */ missing?: boolean };
  /** 取り込んだセッションを、まだ続きから開いていない */
  importPending?: boolean;
}

/**
 * プロジェクトのロックの見え方。
 * - offline：GitHub と同期できない（この端末だけで作業を続ける）
 * - disabled：端末の情報がなくロックを使わない（テストなど）
 */
export type LockView =
  | LockStatus
  | { state: 'offline'; message: string }
  | { state: 'disabled' }
  /** 開いたばかりで、GitHub との同期とロックの確認を裏で進めている */
  | { state: 'checking' };

/** プロジェクトのフォルダの位置 */
export interface FolderHead {
  /** ブランチの名前（ブランチに乗っていなければ、同じコミットを指すブランチ） */
  name?: string;
  /** どのブランチにも乗っていない */
  detached: boolean;
}

/** 取り込んだスレッドに自動で送る、状況を整理させる最初の1通 */
export const ORIENT_PROMPT =
  '（Iolite より）このセッションを Iolite に取り込みました。続きを始める前に、いまの状況を整理してください。' +
  'いまのブランチ（git で確かめる）、目的、終わったこと、途中のこと、次にやることを短くまとめてください。ファイルは変更しないでください。';

/** フォルダを比べるための形（Windows は大文字・小文字を区別しない） */
function folderKey(folder: string): string {
  const p = path.resolve(folder);
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

/** 取り込みの一覧：作業フォルダ1つぶん */
export interface ClaudeImportGroup {
  cwd: string;
  /** Iolite のプロジェクトになっていれば、その ID と名前 */
  projectId?: string;
  projectName?: string;
  /** そのフォルダにメモリーがあるか */
  hasMemory: boolean;
  /** メモリーを project.md に取り込み済みか（開いているプロジェクトだけ分かる） */
  memoryImported: boolean;
  sessions: {
    sessionId: string;
    title: string;
    firstPrompt: string;
    lastAt: string;
    imported: boolean;
    /** 最後に作業していたブランチ */
    branch?: string;
  }[];
}

/** 画面から来た変更を確かめる（知らない値は捨てる） */
function normalizePatch(patch: Partial<RunSettings>): Partial<RunSettings> {
  const full = normalizeRunSettings({ ...DEFAULT_RUN_SETTINGS, ...patch });
  const out: Partial<RunSettings> = {};
  if ('permissionMode' in patch && full.permissionMode === patch.permissionMode) out.permissionMode = full.permissionMode;
  // model・effort は undefined（既定に戻す）も受ける
  if ('model' in patch) out.model = full.model;
  if ('effort' in patch) out.effort = full.effort;
  return out;
}

/** 画面に送るイベント（スレッドのイベント＋窓口が足すもの） */
export type HostThreadEvent =
  | ThreadEvent
  /** 作者の発言を受けてから、要約の更新・入れ替えまで含めて終わるまで true */
  | { type: 'busy'; busy: boolean }
  /** ほかのスレッドから質問が届いた（この発言として会話に出す） */
  | { type: 'external_message'; text: string; from: string }
  /** 一覧の行が変わった（タイトル・要約の1行目・使用量など） */
  | { type: 'thread_updated'; thread: ThreadRow }
  /** ほかの端末から送られた発言（サーバーモードだけ） */
  | { type: 'user_message'; text: string; attachments?: string[] }
  /** 許可の確認に、どれかの端末で答えた（サーバーモードだけ） */
  | { type: 'permission_answered'; requestId: string; behavior: 'allow' | 'deny'; answers?: Record<string, string> }
  /** 会話のいまの全体（サーバーモードだけ）。live は返答の途中の分（途中でなければ undefined） */
  | { type: 'resync'; entries: LogEntry[]; plan?: Plan; live?: { startedAt: number; events: HostThreadEvent[] }; background?: BackgroundTask[] }
  | { type: 'error'; message: string };

export interface HostEvent {
  projectId: string;
  threadId: string;
  event: HostThreadEvent;
}

/** プロジェクト単位のイベント（ロック・同期） */
/** 画面に出す決まりと提案 */
export interface RulesView extends Rules {
  proposals: RuleProposal[];
  /** 資料の見出しと長さ（中身は、エージェントが必要なときに読む） */
  notes: { title: string; length: number }[];
}

export type HostProjectEvent = {
  projectId: string;
  event:
    | { type: 'lock'; lock: LockView }
    /** ほかの端末の変更を取り込んだ（一覧と会話を読み直す） */
    | { type: 'remote_updated' }
    /** ほかの端末の操作で、スレッドの一覧が変わった（サーバーモードだけ） */
    | { type: 'threads_changed' }
    /** ほかの端末の操作で、プロジェクトの一覧が変わった（サーバーモードだけ） */
    | { type: 'projects_changed' }
    /** 決まりか、決まりの提案が変わった（共通ルールはアイデアのプロジェクトとして知らせる） */
    | { type: 'rules_changed' }
    | { type: 'sync'; state: 'saving' | 'saved' | 'error'; at: string; message?: string };
};

export interface EngineHostOptions {
  /** MCP サーバー iolite の起動方法 */
  mcpServer: { command: string; args: string[]; env?: Record<string, string> };
  /** 再開パケットなどの一時ファイルの置き場 */
  runtimeDir: string;
  /** iolite の道具のほかに、確認なしで使わせる道具（ブラウザペインの道具など） */
  extraAllowedTools?: readonly string[];
  /** Claude のセッションの記録の置き場（既定は ~/.claude/projects）。テスト用 */
  claudeProjectsDir?: string;
  /** 一時フォルダの中のセッションも一覧に出す（テスト用） */
  claudeIncludeTemporary?: boolean;
  /** この端末。省略するとロックを使わない */
  device?: DeviceInfo;
  /** ワークスペース（iolite-home）。省略するとアイデアとプロジェクト一覧を使わない */
  workspace?: {
    homePath: string;
    localPathsFile: string;
    tasksDir?: string;
    /** Iolite のフォルダ（アイデア・タスク・プロジェクトの置き場）。省くと iolite-home の親 */
    baseDir?: string;
  };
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
  /** 開いたときの同期とロックの確認が終わる（書き込む前に待つ） */
  ready: Promise<void>;
}

/** 開いたばかりのロックの見え方（端末の情報がなければロックを使わない） */
const rt0Lock = (withDevice: boolean): LockView => (withDevice ? { state: 'checking' } : { state: 'disabled' });

/** 自分のリポジトリを持つプロジェクトか（アイデアとタスクは持たない） */
const hasRepo = (project: ProjectRef) => project.kind !== 'inbox' && project.kind !== 'task';

/** タスクのスレッドの引き継ぎに入れる説明 */
const TASK_SECTION =
  '\n\n## タスク\n\nこれは、プロジェクトにはしない単発・繰り返しの作業をする「タスク」のスレッドです。会話と要約はこの端末だけに保存されます。' +
  '作ったファイルは、指定がなければ作業フォルダに置き、どこに置いたかを伝えてください。' +
  '繰り返し頼まれそうな作業は、やり方と前回の結果を要約に残してください。' +
  'git リポジトリでないフォルダでは変更を元に戻せません。もともとあるファイルを書き換える・移す・消すときは、先に対象を示して確かめるか、写しを取ってください。';

/** フォルダを移したあとの引き継ぎに入れる注意（会話や要約に残っている前の場所を使わせない） */
const movedSection = (cwd: string, earlier: readonly string[]) =>
  earlier.length === 0
    ? ''
    : `\n\n## フォルダの移動\n\nこの作業フォルダは、${earlier.map((p) => `\`${p}\``).join('、')} から \`${cwd}\` に移りました。` +
      '会話や要約、メモに前の場所のパスが出てきたら、いまの場所に読み替えてください。前の場所のファイルは読み書きしないでください。';

const canWrite = (lock: LockView) => lock.state === 'mine' || lock.state === 'offline' || lock.state === 'disabled';

/** 同じフォルダか（Windows・Mac は大文字小文字を区別しない） */
function samePath(a: string, b: string): boolean {
  const norm = (p: string) => {
    const r = path.resolve(p).replace(/[\\/]+$/, '');
    return process.platform === 'linux' ? r : r.toLowerCase();
  };
  return norm(a) === norm(b);
}

/**
 * フォルダの位置。ブランチに乗っていればそのブランチ。
 * どのブランチにも乗っていない（detached）ときは、同じコミットを指すブランチ（main・master を優先）を name にし、detached を付ける
 */
async function headOf(dir: string): Promise<FolderHead> {
  if (!existsSync(dir)) return { detached: false };
  try {
    const name = (await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
    if (name && name !== 'HEAD') return { name, detached: false };
    const at = (await git(dir, ['branch', '--points-at', 'HEAD', '--format=%(refname:short)']))
      .split(/\r?\n/)
      .map((b) => b.trim())
      .filter((b) => b && !b.startsWith('iolite/') && !b.startsWith('('));
    const preferred = at.find((b) => b === 'main') ?? at.find((b) => b === 'master') ?? at[0];
    return { ...(preferred ? { name: preferred } : {}), detached: true };
  } catch {
    return { detached: false };
  }
}

const agentName = (agent: AgentKind) => (agent === 'antigravity' ? 'Antigravity' : 'Claude Code');

/** エージェントを切り替えて作ったスレッドの最初の1通（引き継ぎを読んで確かめるだけ。トークンを節約する） */
function forkOrientPrompt(title: string, from: AgentKind): string {
  return (
    `（Iolite より）このスレッドは、${agentName(from)} で進めていたスレッド「${title}」を引き継いだものです。` +
    '引き継ぎ（要約・やることリスト）を読み、いまの状況と次にやることを3行以内で確かめてください。' +
    '調べるのは必要な分だけにし、ファイルは変更しないでください。'
  );
}

/** タスクの作業フォルダの様子（プロジェクトにするときに画面に出す） */
export type TaskFolderInfo = FolderInfo & {
  /** 作者が選んだのではなく、Iolite が自動で作ったフォルダ */
  auto: boolean;
};

/** アイデア・タスクをプロジェクトにするときの、作業フォルダとブランチ */
export interface NewProjectOptions {
  place:
    /** 新しいフォルダを作る（parentDir を省くと、Iolite のフォルダの projects） */
    | { kind: 'new'; name: string; parentDir?: string }
    /** すでにあるフォルダを使う */
    | { kind: 'existing'; folder: string }
    /** タスクの作業フォルダをそのまま使う */
    | { kind: 'task' };
  /** 作業するブランチ（なければ作る） */
  branch: string;
  /** GitHub に非公開リポジトリを作る（すでにリモートのあるリポジトリを使うときは見ない） */
  github: boolean;
  /** GitHub のリポジトリ名（省くとフォルダ名。日本語のフォルダなど、名前を変えたいとき） */
  repoName?: string;
}

export class EngineHost {
  /** 作者の発言を受けて、返答・要約の更新などが終わるまでのスレッド */
  readonly #sending = new Set<string>();
  readonly #opts: EngineHostOptions;
  readonly #listeners = new Set<(e: HostEvent) => void>();
  readonly #projectListeners = new Set<(e: HostProjectEvent) => void>();
  readonly #runtimes = new Map<string, Promise<Runtime>>();
  /** threadId → セッションとそのプロジェクト */
  readonly #sessions = new Map<string, { projectId: string; session: ThreadSession }>();
  #timers: ReturnType<typeof setInterval>[] = [];
  #workspace: Promise<Workspace> | undefined;
  /** 開き終わったワークスペース */
  #openWorkspace: Workspace | undefined;

  constructor(options: EngineHostOptions) {
    this.#opts = options;
  }

  // ---- ワークスペース（プロジェクト一覧・アイデア） ----

  #ws(): Promise<Workspace> {
    const ws = this.#opts.workspace;
    if (!ws) return Promise.reject(new Error('ワークスペース（iolite-home）が設定されていません'));
    if (!this.#workspace) {
      this.#workspace = Workspace.open(ws);
      this.#workspace.then(
        (w) => (this.#openWorkspace = w),
        () => (this.#workspace = undefined),
      );
    }
    return this.#workspace;
  }

  /** Iolite のフォルダ（アイデア・タスク・プロジェクトの置き場） */
  #base(): string {
    const ws = this.#opts.workspace;
    if (!ws) throw new Error('ワークスペース（iolite-home）が設定されていません');
    return ws.baseDir ?? path.dirname(ws.homePath);
  }

  /** 返答や裏の作業が続いているスレッドがあるか（フォルダを移す前に確かめる） */
  get working(): boolean {
    return this.#sending.size > 0 || [...this.#sessions.values()].some((s) => s.session.busy || s.session.hasBackground);
  }

  /** フォルダを移すときに見る、いまの場所 */
  async relocateSource(): Promise<RelocateSource> {
    const ws = await this.#ws();
    const projects = (await ws.list()).flatMap((p) => (p.kind === 'project' && p.path ? [{ id: p.id, name: p.name, path: p.path }] : []));
    return { base: this.#base(), homePath: ws.homePath, projects, oldIdeas: this.#oldIdeas() };
  }

  /** 前のアイデアの置き場（一時フォルダ） */
  #oldIdeas(): string {
    return path.join(this.#opts.runtimeDir, 'inbox-work');
  }

  /** アイデアを先頭にしたプロジェクト一覧 */
  async listProjects(): Promise<ProjectListing[]> {
    return (await this.#ws()).list();
  }

  /** ID からプロジェクトを引く。この端末にフォルダがなければエラー */
  async getProject(id: string): Promise<ProjectRef> {
    const found = await (await this.#ws()).get(id);
    if (!found) throw new Error(`プロジェクトが見つかりません: ${id}`);
    if (!found.path) throw new Error(`「${found.name}」はこの端末にまだありません（clone してから「フォルダを開く」で登録してください）`);
    return { id: found.id, name: found.name, path: found.path, kind: found.kind };
  }

  /**
   * 手元のフォルダをプロジェクトとして登録する（一覧に新しく足したらワークスペースを保存する）。
   * copy なら、Iolite のフォルダに写したものを使う（元のフォルダは残す）
   */
  async addProjectFolder(folder: string, options: { copy?: boolean } = {}): Promise<ProjectListing> {
    const ws = await this.#ws();
    if (options.copy) folder = await this.#copyIntoBase(ws, folder);
    const inbox = await this.#runtime(await this.getProject(INBOX_ID));
    const { listing, added, renamed } = await this.#enqueue(inbox, () => ws.addFolder(folder));
    if (added) await this.#save(inbox, `Iolite：プロジェクト「${listing.name}」を追加`);
    else if (renamed) await this.#save(inbox, `Iolite：プロジェクトの名前を「${listing.name}」に変更`);
    // フォルダの場所が変わった（名前を変えた・移した）プロジェクトは、新しい場所で開き直す
    const cached = this.#runtimes.get(listing.id);
    const old = cached ? await cached.catch(() => undefined) : undefined;
    if (old && old.project.kind !== 'inbox' && listing.path && (old.project.path !== listing.path || renamed)) {
      await this.#closeSessions(listing.id);
      this.#runtimes.delete(listing.id);
    }
    return listing;
  }

  /** フォルダを、コミットしていない変更や .env も含めて Iolite のフォルダに写す。写した場所を返す */
  async #copyIntoBase(ws: Workspace, folder: string): Promise<string> {
    const info = await inspectFolder(folder);
    // リポジトリでなければ、そのまま渡して断らせる
    if (!info.isRepo) return folder;
    const from = path.resolve(info.path);
    if (samePath(from, ws.homePath)) throw new Error('ワークスペース（iolite-home）自体はプロジェクトにできません');
    if (relativeInside(this.#base(), from) !== undefined) return from;
    if ((await stat(path.join(from, '.git')).catch(() => undefined))?.isFile()) {
      throw new Error('git worktree のフォルダはコピーできません。いまの場所のまま使ってください');
    }
    const id = projectIdFor(await originUrl(from), from);
    if ((await ws.get(id))?.path) throw new Error('このリポジトリは、すでにプロジェクトに追加されています');
    const move: FolderMove = { from, to: path.join(projectsBase(this.#base()), path.basename(from)), copy: true };
    await copyFolders([move]);
    await copyClaudeMemory([move], (cwd) => claudeStoreDirFor(cwd, this.#opts.claudeProjectsDir));
    await ws.addMove(move);
    return move.to;
  }

  /** GitHub などのリポジトリを、Iolite のフォルダに clone してプロジェクトにする */
  async cloneProject(url: string): Promise<ProjectListing> {
    const parent = projectsBase(this.#base());
    await mkdir(parent, { recursive: true });
    return this.addProjectFolder(await cloneRepository(url, parent));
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
        const inbox = project.kind === 'inbox';
        // アイデアは iolite-home（main ブランチ）の inbox/ に、プロジェクトは iolite/state ブランチに置く
        const store = inbox
          ? (await this.#ws()).store
          : project.kind === 'task'
            ? (await this.#ws()).tasks
          : await StateStore.open({ repoPath: project.path, knownSecrets: collectEnvSecrets(project.path) });
        const rt: Runtime = {
          project,
          threads: new ThreadStore(store, { prefix: inbox ? 'inbox/' : '' }),
          sync: this.#opts.device && !store.local ? new ProjectSync(store, this.#opts.device) : undefined,
          lock: rt0Lock(this.#opts.device !== undefined && !store.local),
          queue: Promise.resolve(),
          ready: Promise.resolve(),
        };
        // 手元のセーブデータはすぐ読めるようにし、GitHub との同期とロックの確認は裏で進める（起動を待たせない）。
        // 終わったらロックの知らせが届くので、画面は一覧を読み直す
        if (rt.sync) {
          this.#emitProject(project.id, { type: 'lock', lock: rt.lock });
          rt.ready = this.#enqueue(rt, () => this.#setLock(rt, () => rt.sync!.acquire())).then(() => undefined);
        }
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
    if (rt.sync?.takeUpdated()) this.#emitProject(rt.project.id, { type: 'remote_updated' });
    if (!canWrite(rt.lock)) await this.#closeSessions(rt.project.id);
    return rt.lock;
  }

  /** ロックの様子。wait なら、開いたときの同期とロックの確認が終わるのを待つ（既定は待たずに今の様子） */
  async lockStatus(project: ProjectRef, options: { wait?: boolean } = {}): Promise<LockView> {
    const rt = await this.#runtime(project);
    if (options.wait) await rt.ready;
    return rt.lock;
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
    // タスクはこの端末のファイルに書いた時点で保存できている
    if (!canWrite(rt.lock) || rt.threads.store.local) return;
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
        // スレッドの作業ブランチも送る（ほかの端末で続きから作業できるように。未コミットの変更は送られない）
        if (hasRepo(rt.project) && canWrite(rt.lock)) await pushThreadBranches(rt.project.path);
        this.#emitProject(id, { type: 'sync', state: 'saved', at: new Date().toISOString() });
      } catch (err) {
        this.#emitProject(id, { type: 'sync', state: 'error', at: new Date().toISOString(), message: (err as Error).message });
      }
    });
  }

  readonly #following = new Set<Runtime>();

  /**
   * 閲覧のみのあいだ、ほかの端末の変更を取り込む。ロックは取らない（空いたら画面に出し、作者が押したら取る）。
   * 失敗しても offline（書ける扱い）にはせず、閲覧のみのまま次の回を待つ
   */
  async #follow(rt: Runtime): Promise<void> {
    if (!rt.sync || (rt.lock.state !== 'other' && rt.lock.state !== 'free') || this.#following.has(rt)) return;
    this.#following.add(rt);
    try {
      await this.#enqueue(rt, async () => {
        // 順番を待つあいだに編集できるようになっていれば、何もしない
        if (rt.lock.state !== 'other' && rt.lock.state !== 'free') return;
        const seen = await rt.sync!.inspect();
        await this.#setLock(rt, () => Promise.resolve(seen));
      });
    } catch {
      // つながらないときなど。次の回でまた試す
    } finally {
      this.#following.delete(rt);
    }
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
      setInterval(() => void this.#openRuntimes().then((rts) => Promise.all(rts.flatMap((rt) => [this.#heartbeat(rt), this.#follow(rt)]))), heartbeatMs),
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
    // 送るのに1つ数秒かかるので、プロジェクトごとに同時に進める（置き場はそれぞれ別なので、ぶつからない）
    await Promise.all((await this.#openRuntimes()).map((rt) => this.#letGo(rt)));
  }

  /** 保存してロックを手放す */
  async #letGo(rt: Runtime): Promise<void> {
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

  /** 書き込めるか確かめる（開いたばかりなら、同期とロックの確認が終わるのを待つ） */
  async #assertWritable(rt: Runtime): Promise<void> {
    await rt.ready;
    const lock = rt.lock;
    if (canWrite(lock)) return;
    if (lock.state === 'other') throw new Error(`このプロジェクトは「${lock.lock.deviceName}」で使用中です`);
    throw new Error('このプロジェクトのロックを取れていません。「再確認」を押してください');
  }

  // ---- スレッド ----

  async #row(threads: ThreadStore, meta: ThreadMeta): Promise<ThreadRow> {
    const [state, summary, plan] = await Promise.all([threads.state(meta.id), threads.summary(meta.id), threads.plan(meta.id)]);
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
      updatedAt: state.updatedAt,
      run: state.run ?? { ...DEFAULT_RUN_SETTINGS },
      agent: state.agent,
      ...(meta.importedFrom ? { importedFrom: meta.importedFrom, importPending: !!state.importSessionId } : {}),
      ...(meta.workBranch && !meta.branch ? { workBranch: meta.workBranch } : {}),
      ...(meta.branchMoved && !meta.branch ? { branchMoved: meta.branchMoved } : {}),
      ...(plan && plan.items.length ? { plan } : {}),
      ...(await this.#folderRow(threads, meta)),
    };
  }

  /** 選んだ作業フォルダ（この端末にあるときだけ） */
  #threadFolder(meta: ThreadMeta): string | undefined {
    const folder = !meta.branch && meta.folder ? this.#now(meta.folder) : undefined;
    return folder && existsSync(folder) ? folder : undefined;
  }

  /** 覚えていたフォルダの、いまの場所 */
  #now(folder: string): string {
    return this.#openWorkspace?.currentPath(folder) ?? folder;
  }

  async #folderRow(threads: ThreadStore, saved: ThreadMeta): Promise<Pick<ThreadRow, 'folder' | 'workBranch'>> {
    const meta = saved.folder ? { ...saved, folder: this.#now(saved.folder) } : saved;
    if (threads.store.local) {
      if (!meta.folder) return {};
      const at = { path: meta.folder, name: path.basename(meta.folder) || meta.folder };
      if (!existsSync(meta.folder)) return { folder: { ...at, head: { detached: false }, missing: true } };
      // 作業の途中でリポジトリになることがあるので、そのつど確かめる
      const isRepo = await isGitFolder(meta.folder);
      const head = isRepo ? await this.#taskHead(meta.folder) : { detached: false };
      return { folder: { ...at, head, isRepo }, ...(head.name ? { workBranch: head.name } : {}) };
    }
    const dir = this.#threadFolder(meta);
    return dir ? { folder: { path: dir, name: path.basename(dir), head: await headOf(dir) } } : {};
  }

  /** タスクのフォルダの位置（最初のコミットの前でも、ブランチの名前を返す） */
  async #taskHead(dir: string): Promise<FolderHead> {
    const r = await runGit(dir, ['symbolic-ref', '--short', '-q', 'HEAD']);
    return r.exitCode === 0 && r.stdout.trim() ? { name: r.stdout.trim(), detached: false } : headOf(dir);
  }

  /** タスクの作業フォルダ（まだ決まっていなければ undefined） */
  async taskFolder(threadId: string): Promise<TaskFolderInfo | undefined> {
    const rt = await this.#runtime(await this.getProject(TASKS_ID));
    const saved = (await rt.threads.meta(threadId))?.folder;
    const folder = saved && this.#now(saved);
    if (!folder || !existsSync(folder)) return undefined;
    return { ...(await inspectFolder(folder)), auto: isInside(taskBase(this.#base()), folder) };
  }

  /**
   * スレッドの作業フォルダに選べるフォルダ：プロジェクトのフォルダと、同じリポジトリのほかの worktree
   * （Iolite がスレッド専用に作ったもの（iolite/…）は除く）
   */
  async listFolders(project: ProjectRef): Promise<{ path: string; name: string; branch?: string; root: boolean }[]> {
    if (!hasRepo(project)) return [];
    const out = await git(project.path, ['worktree', 'list', '--porcelain']);
    const folders: { path: string; name: string; branch?: string; root: boolean }[] = [];
    for (const block of out.split(/\r?\n\r?\n/)) {
      const dir = /^worktree (.+)$/m.exec(block)?.[1];
      if (!dir || /^prunable/m.test(block)) continue;
      const branch = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1];
      if (branch?.startsWith('iolite/')) continue;
      const full = path.resolve(dir);
      if (!existsSync(full)) continue;
      folders.push({ path: full, name: path.basename(full), ...(branch ? { branch } : {}), root: samePath(full, project.path) });
    }
    if (!folders.some((f) => f.root)) folders.unshift({ path: project.path, name: path.basename(project.path), root: true });
    return folders.sort((a, b) => Number(b.root) - Number(a.root));
  }

  /**
   * スレッドの作業フォルダを変える（folder を省くとプロジェクトのフォルダに戻す）。
   * いまのセッションは要約を更新させてから閉じ、次の送信から新しいフォルダで動かす
   */
  async setThreadFolder(project: ProjectRef, threadId: string, folder?: string): Promise<ThreadRow> {
    if (project.kind === 'inbox') throw new Error('アイデアのスレッドには作業フォルダがありません');
    const rt = await this.#runtime(project);
    await this.#assertWritable(rt);
    const live = this.#sessions.get(threadId);
    if (live?.session.busy) throw new Error('返答の途中です。終わってから変更してください');
    let target: string | undefined;
    if (folder !== undefined && project.kind === 'task') {
      // タスクは、git リポジトリでなくてもどのフォルダでも使える
      target = await this.#checkTaskFolder(folder);
    } else if (folder !== undefined) {
      const found = (await this.listFolders(project)).find((f) => samePath(f.path, folder));
      if (!found) throw new Error(`このリポジトリの作業フォルダではありません：${folder}`);
      target = found.root ? undefined : found.path;
    }
    const head = project.kind === 'task' ? undefined : await headOf(target ?? project.path);
    const meta = await this.#enqueue(rt, async () => {
      const m = await rt.threads.meta(threadId);
      if (!m) throw new Error(`スレッドが見つかりません: ${threadId}`);
      if (m.branch) throw new Error('専用のブランチで作業しているスレッドです');
      if (target) m.folder = target;
      else delete m.folder;
      if (head?.name) m.workBranch = head.name;
      delete m.branchMoved;
      await rt.threads.saveMeta(m);
      return m;
    });
    if (live) {
      this.#sessions.delete(threadId);
      await live.session.swap('task_boundary').catch(() => undefined);
      await live.session.close();
    }
    const row = await this.#row(rt.threads, meta);
    this.#emit(project.id, threadId, { type: 'thread_updated', thread: row });
    return row;
  }

  async listThreads(project: ProjectRef): Promise<ThreadRow[]> {
    const rt = await this.#runtime(project);
    const { threads } = rt;
    // Iolite の外でマージしていても、開いたときに作業ブランチをマージ先へ移す
    if (hasRepo(project) && canWrite(rt.lock)) {
      const current = await this.currentBranch(project);
      if (current) await this.#followMerges(rt, current).catch(() => undefined);
    }
    const metas = await threads.list();
    const rows = await Promise.all(metas.map((m) => this.#row(threads, m)));
    // 新しいものを上に
    return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async createThread(project: ProjectRef, title = DEFAULT_THREAD_TITLE, agent?: AgentKind): Promise<ThreadRow> {
    const rt = await this.#runtime(project);
    await this.#assertWritable(rt);
    // 新しいスレッドは、このプロジェクトで最後に使ったスレッドのエージェントと設定で始める
    const rows = await this.listThreads(project);
    const last = rows.filter((r) => r.updatedAt).sort((a, b) => b.updatedAt!.localeCompare(a.updatedAt!))[0];
    const kind = agent ?? last?.agent ?? 'claude-code';
    // プロジェクトのフォルダで作業するので、いまのブランチを作業ブランチとして覚える
    const meta = await rt.threads.create({ title, workBranch: await this.currentBranch(project), agent: kind });
    if (last) {
      const state = await rt.threads.state(meta.id);
      await rt.threads.saveState(meta.id, { ...state, run: last.agent === kind ? { ...last.run } : runForSwitch(kind, last.run) });
    }
    return this.#row(rt.threads, meta);
  }

  /** タスクの作業フォルダにできるか確かめる */
  async #checkTaskFolder(folder: string): Promise<string> {
    const target = path.resolve(folder);
    if (!(await stat(target).catch(() => undefined))?.isDirectory()) throw new Error(`フォルダが見つかりません：${folder}`);
    const home = (await this.#ws()).homePath;
    if (samePath(target, home) || isInside(home, target)) throw new Error('Iolite のセーブデータのフォルダは、作業フォルダにできません');
    return target;
  }

  /** 名前と作業フォルダを決めて、タスクを始める。folder を省くと、名前のフォルダを新しく作る */
  async createTask(options: { name: string; folder?: string }): Promise<ThreadRow> {
    const project = await this.getProject(TASKS_ID);
    const name = options.name.replace(/\s+/g, ' ').trim().slice(0, 100);
    if (!name) throw new Error('名前を入れてください');
    const folder = options.folder === undefined ? await createNamedTaskFolder(taskBase(this.#base()), name) : await this.#checkTaskFolder(options.folder);
    const { id } = await this.createThread(project, name);
    return this.setThreadFolder(project, id, folder);
  }

  /**
   * スレッドのエージェントを切り替える。まだ会話がなければそのまま切り替える。
   * 会話があれば、元のスレッドは残し、要約・やることリスト・作業ブランチ・作業フォルダを引き継いだ新しいスレッドを作り、
   * 状況を把握させる短い1通を送る（トークンを使いすぎないよう、引き継ぎを読んで確かめるだけ）
   */
  async switchAgent(project: ProjectRef, threadId: string, agent: AgentKind): Promise<ThreadRow> {
    const rt = await this.#runtime(project);
    await this.#assertWritable(rt);
    if (this.#sending.has(threadId)) throw new Error('返答の途中は切り替えられません');
    const meta = await rt.threads.meta(threadId);
    if (!meta) throw new Error(`スレッドが見つかりません: ${threadId}`);
    const state = await rt.threads.state(threadId);
    if (state.agent === agent) return this.#row(rt.threads, meta);
    if (state.turns === 0) {
      const existing = this.#sessions.get(threadId);
      if (existing) {
        this.#sessions.delete(threadId);
        await existing.session.close();
      }
      await this.#enqueue(rt, () => rt.threads.saveState(threadId, { ...state, agent, run: runForSwitch(agent, state.run ?? { ...DEFAULT_RUN_SETTINGS }) }));
      const row = await this.#row(rt.threads, meta);
      this.#emit(project.id, threadId, { type: 'thread_updated', thread: row });
      return row;
    }
    const [summary, plan] = await Promise.all([rt.threads.summary(threadId), rt.threads.plan(threadId)]);
    const created = await this.#enqueue(rt, async () => {
      const m = await rt.threads.create({
        title: meta.title,
        agent,
        ...(meta.parentId ? { parentId: meta.parentId } : {}),
        ...(meta.workBranch ? { workBranch: meta.workBranch } : {}),
      });
      if (meta.folder) await rt.threads.saveMeta({ ...m, folder: meta.folder });
      const s = await rt.threads.state(m.id);
      await rt.threads.saveState(m.id, { ...s, run: runForSwitch(agent, state.run ?? { ...DEFAULT_RUN_SETTINGS }) });
      if (summary) await rt.threads.saveSummary(m.id, summary);
      if (plan) await rt.threads.savePlan(m.id, plan);
      return (await rt.threads.meta(m.id)) ?? m;
    });
    await this.#save(rt, `Iolite：スレッド「${meta.title}」を ${agentName(agent)} で引き継ぐ`);
    const row = await this.#row(rt.threads, created);
    void this.send(project, created.id, forkOrientPrompt(meta.title, state.agent)).catch(() => undefined);
    return row;
  }

  /** agy の契約のプラン（端末に覚えたもの） */
  #agyPlanFile = () => path.join(this.#opts.runtimeDir, 'agy-plan.json');
  #saveAgyPlan(name: string): void {
    void mkdir(this.#opts.runtimeDir, { recursive: true })
      .then(() => writeFile(this.#agyPlanFile(), JSON.stringify({ plan: name }), 'utf8'))
      .catch(() => undefined);
  }

  /** ログイン済みのサービスの状態（Claude Code はメールアドレスも。画面の表示だけに使い、保存しない） */
  async agentStatuses(): Promise<{ claude: AgentAuthStatus; antigravity: AgentAuthStatus }> {
    const [claude, agy, plan] = await Promise.all([
      claudeAuthStatus(),
      agyAuthStatus(),
      readFile(this.#agyPlanFile(), 'utf8')
        .then((t) => (JSON.parse(t) as { plan?: unknown }).plan)
        .catch(() => undefined),
    ]);
    return { claude, antigravity: { ...agy, ...(typeof plan === 'string' ? { plan } : {}) } };
  }

  /** agy の利用上限（メッセージを送らずに `agy usage` で取る） */
  agyUsage(): Promise<AgyUsageGroup[]> {
    return fetchAgyUsage();
  }

  /** agy のモデルの一覧 */
  agyModels(): Promise<AgyModelInfo[]> {
    return fetchAgyModels();
  }

  /**
   * プロジェクトのフォルダの位置。ブランチに乗っていればそのブランチ。
   * どのブランチにも乗っていない（detached）ときは、同じコミットを指すブランチ（main・master を優先）を name にし、detached を付ける
   * （main を別の worktree で開いていて、開発用のフォルダは main の位置にブランチなしで置く、という使い方のため）
   */
  async folderHead(project: ProjectRef): Promise<FolderHead> {
    if (!hasRepo(project)) return { detached: false };
    return headOf(project.path);
  }

  /**
   * プロジェクトのフォルダでいま使っているブランチ（アイデアやブランチがないときは undefined）。
   * ブランチに乗っていなければ、同じコミットを指すブランチとみなす（folderHead を参照）
   */
  async currentBranch(project: ProjectRef): Promise<string | undefined> {
    return (await this.folderHead(project)).name;
  }

  /** タスクの作業フォルダが git リポジトリなら、その場所 */
  async #taskRepo(project: ProjectRef, threadId: string | undefined): Promise<string | undefined> {
    const folder = threadId ? (await (await this.#runtime(project)).threads.meta(threadId))?.folder : undefined;
    return folder && (await isGitFolder(folder)) ? folder : undefined;
  }

  /** プロジェクトの手元のブランチ（最近コミットした順。タスクならスレッドのフォルダのもの）と、フォルダのいまのブランチ */
  async listBranches(project: ProjectRef, threadId?: string): Promise<{ branches: string[]; current?: string }> {
    const isTask = project.kind === 'task';
    const dir = isTask ? await this.#taskRepo(project, threadId) : hasRepo(project) ? project.path : undefined;
    if (!dir) return { branches: [] };
    const out = await git(dir, ['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', 'refs/heads']);
    // Iolite がスレッド専用に作ったブランチ（iolite/…）は、ここでは出さない
    const branches = out.split(/\r?\n/).filter((b) => b && !b.startsWith('iolite/'));
    return { branches, current: isTask ? (await this.#taskHead(dir)).name : await this.currentBranch(project) };
  }

  /**
   * スレッドの作業ブランチを変える。switchFolder なら、プロジェクトのフォルダもそのブランチに切り替える。
   * 切り替えられなかったとき（コミットしていない変更があるなど）も作業ブランチは変え、理由を返す
   * （入力欄の上の案内から、あとで切り替えられる）
   */
  async setWorkBranch(
    project: ProjectRef,
    threadId: string,
    branch: string,
    options: { switchFolder?: boolean } = {},
  ): Promise<{ thread: ThreadRow; current?: string; switchError?: string }> {
    if (project.kind === 'inbox') throw new Error('アイデアのスレッドにはブランチがありません');
    const rt = await this.#runtime(project);
    await this.#assertWritable(rt);
    const { branches } = await this.listBranches(project, threadId);
    if (!branches.includes(branch)) throw new Error(`ブランチが見つかりません：${branch}`);
    if (project.kind === 'task') {
      // タスクは作業ブランチを別に覚えず、フォルダのブランチをそのまま使う
      const dir = (await this.#taskRepo(project, threadId))!;
      if (this.#sending.has(threadId)) throw new Error('返答の途中です。終わってから切り替えてください');
      await switchFolderBranch(dir, branch);
      const row = await this.#row(rt.threads, (await rt.threads.meta(threadId))!);
      this.#emit(project.id, threadId, { type: 'thread_updated', thread: row });
      return { thread: row, current: branch };
    }
    const meta = await this.#enqueue(rt, async () => {
      const m = await rt.threads.meta(threadId);
      if (!m) throw new Error(`スレッドが見つかりません: ${threadId}`);
      if (m.branch) throw new Error('専用のブランチで作業しているスレッドです');
      m.workBranch = branch;
      delete m.branchMoved;
      await rt.threads.saveMeta(m);
      return m;
    });
    let switchError: string | undefined;
    if (options.switchFolder && (await this.currentBranch(project)) !== branch) {
      await this.switchBranch(project, branch).catch((err: Error) => {
        switchError = err.message;
      });
    }
    const row = await this.#row(rt.threads, meta);
    this.#emit(project.id, threadId, { type: 'thread_updated', thread: row });
    return { thread: row, current: await this.currentBranch(project), ...(switchError ? { switchError } : {}) };
  }

  /**
   * マージ済みの作業ブランチをマージ先へ移す。
   * 作業ブランチが current ではなく、current にマージ済み（または消されている）スレッドを current に移し、お知らせを付ける。
   * except のスレッドは移さない（いま返答したスレッドは自分で更新する）
   */
  async #followMerges(rt: Runtime, current: string, except?: string): Promise<void> {
    const repo = rt.project.path;
    const merged = new Map<string, boolean>();
    const isMerged = async (branch: string) => {
      if (!merged.has(branch)) {
        const exists = (await runGit(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])).exitCode === 0;
        // 消されたブランチはマージ後に片付けたものとみなす。あれば、current に含まれているかで決める
        const ok =
          !exists ||
          (await runGit(repo, ['merge-base', '--is-ancestor', `refs/heads/${branch}`, `refs/heads/${current}`])).exitCode === 0;
        merged.set(branch, ok);
      }
      return merged.get(branch)!;
    };
    for (const meta of await rt.threads.list()) {
      // 別の作業フォルダのスレッドは、そのフォルダのブランチを追う（ここでは動かさない）
      if (meta.id === except || meta.branch || this.#threadFolder(meta) || !meta.workBranch || meta.workBranch === current) continue;
      if (!(await isMerged(meta.workBranch))) continue;
      const from = meta.workBranch;
      await this.#enqueue(rt, async () => {
        const m = await rt.threads.meta(meta.id);
        if (!m || m.workBranch !== from) return;
        m.workBranch = current;
        m.branchMoved = { from, to: current };
        await rt.threads.saveMeta(m);
      });
      const updated = await rt.threads.meta(meta.id);
      if (updated) {
        this.#emit(rt.project.id, meta.id, { type: 'thread_updated', thread: await this.#row(rt.threads, updated) });
      }
    }
  }

  /**
   * プロジェクトのフォルダのブランチを切り替える（スレッドの作業ブランチに合わせるため）。
   * コミットしていない変更があるとき・そのプロジェクトで返答の途中のスレッドがあるときは切り替えない
   */
  async switchBranch(project: ProjectRef, branch: string): Promise<string | undefined> {
    if (!hasRepo(project)) throw new Error('アイデア・タスクにはプロジェクトのブランチがありません');
    if (!/^[\w./-]+$/.test(branch) || branch.startsWith('-')) throw new Error(`ブランチの名前が正しくありません：${branch}`);
    const rt = await this.#runtime(project);
    await this.#assertWritable(rt);
    for (const entry of this.#sessions.values()) {
      if (entry.projectId === project.id && entry.session.busy) {
        throw new Error('このプロジェクトで返答の途中のスレッドがあります。終わってから切り替えてください');
      }
    }
    await switchFolderBranch(project.path, branch);
    return this.currentBranch(project);
  }

  /** スレッドの名前を変える */
  async renameThread(project: ProjectRef, threadId: string, title: string): Promise<ThreadRow> {
    const name = title.replace(/\s+/g, ' ').trim().slice(0, 100);
    if (!name) throw new Error('名前を入力してください');
    const rt = await this.#runtime(project);
    await this.#assertWritable(rt);
    const meta = await this.#enqueue(rt, async () => {
      const m = await rt.threads.meta(threadId);
      if (!m) throw new Error(`スレッドが見つかりません: ${threadId}`);
      m.title = name;
      await rt.threads.saveMeta(m);
      return m;
    });
    // 動いているセッションの表示名も合わせる
    await this.#sessions.get(threadId)?.session.rename(name);
    const row = await this.#row(rt.threads, meta);
    this.#emit(project.id, threadId, { type: 'thread_updated', thread: row });
    return row;
  }

  /**
   * スレッドを削除する（セーブデータから消す。git の履歴には残る）。
   * 作業場所（ブランチと worktree）は消さない。返答の途中は削除できない
   */
  /**
   * スレッドの親を決める（parentId を省くと親なし）。親は同じプロジェクトのスレッドだけ。
   * 親子は引き継ぎに書かれ、親は仕様の変更を子に伝え、子は全体に関わることを親に伝える
   */
  async setThreadParent(project: ProjectRef, threadId: string, parentId?: string): Promise<ThreadRow> {
    const rt = await this.#runtime(project);
    await this.#assertWritable(rt);
    if (parentId !== undefined) {
      if (parentId === threadId) throw new Error('自分を親にはできません');
      // 親をたどって自分に戻るなら、輪になるので断る
      let cursor: string | undefined = parentId;
      for (let depth = 0; cursor; depth++) {
        const m = await rt.threads.meta(cursor);
        if (!m) throw new Error(`親にするスレッドが、このプロジェクトに見つかりません：${cursor}`);
        if (m.id === threadId || depth > 50) throw new Error('親子が輪になるため、この親にはできません');
        cursor = m.parentId;
      }
    }
    const meta = await this.#enqueue(rt, async () => {
      const m = await rt.threads.meta(threadId);
      if (!m) throw new Error(`スレッドが見つかりません: ${threadId}`);
      if (parentId) m.parentId = parentId;
      else delete m.parentId;
      await rt.threads.saveMeta(m);
      return m;
    });
    await this.#save(rt, `Iolite：スレッド「${meta.title}」の親を${parentId ? '設定' : '外す'}`);
    const row = await this.#row(rt.threads, meta);
    this.#emit(project.id, threadId, { type: 'thread_updated', thread: row });
    return row;
  }

  /**
   * スレッドをアーカイブする（archived: false で戻す）。アーカイブしたスレッドは左パネルに出さず、アーカイブの一覧で見る。
   * 動いているセッションは閉じる（戻して送ると、要約から続ける）
   */
  async archiveThread(project: ProjectRef, threadId: string, archived: boolean): Promise<ThreadRow> {
    const rt = await this.#runtime(project);
    await this.#assertWritable(rt);
    const existing = this.#sessions.get(threadId);
    if (archived && existing?.session.busy) throw new Error('返答の途中はアーカイブできません。止めてからアーカイブしてください');
    const meta = await this.#enqueue(rt, async () => {
      const m = await rt.threads.meta(threadId);
      if (!m) throw new Error(`スレッドが見つかりません: ${threadId}`);
      m.status = archived ? 'closed' : 'active';
      await rt.threads.saveMeta(m);
      return m;
    });
    if (archived && existing) {
      this.#sessions.delete(threadId);
      await existing.session.close();
    }
    await this.#save(rt, `Iolite：スレッド「${meta.title}」を${archived ? 'アーカイブ' : 'アーカイブから戻す'}`);
    const row = await this.#row(rt.threads, meta);
    this.#emit(project.id, threadId, { type: 'thread_updated', thread: row });
    return row;
  }

  // ---- スレッドどうしのやりとり（MCP の道具 list_threads・read_thread・ask_thread から使う） ----

  /** この端末で開けるプロジェクト（ワークスペースがなければ、いま開いているものだけ） */
  async #availableProjects(): Promise<ProjectRef[]> {
    const opened = (await Promise.all([...this.#runtimes.values()].map((p) => p.catch(() => undefined)))).flatMap((rt) =>
      rt ? [rt.project] : [],
    );
    const listed = await this.listProjects().catch(() => []);
    const all = [
      ...listed.flatMap((p): ProjectRef[] => (p.path ? [{ id: p.id, name: p.name, path: p.path, kind: p.kind }] : [])),
      ...opened,
    ];
    return all.filter((p, i) => all.findIndex((q) => q.id === p.id) === i);
  }

  /** スレッドの ID から、そのプロジェクトとメタ情報を探す（この端末にフォルダがあるものだけ） */
  async #findThread(threadId: string): Promise<{ project: ProjectRef; meta: ThreadMeta } | undefined> {
    for (const project of await this.#availableProjects()) {
      const rt = await this.#runtime(project).catch(() => undefined);
      const meta = await rt?.threads.meta(threadId).catch(() => undefined);
      if (meta) return { project, meta };
    }
    return undefined;
  }

  /** 全プロジェクトのスレッド（アーカイブしたものを除く。新しい順） */
  async listAllThreads(): Promise<
    { id: string; title: string; project: string; parentId?: string; now?: string; updatedAt?: string; busy: boolean }[]
  > {
    const out: { id: string; title: string; project: string; parentId?: string; now?: string; updatedAt?: string; busy: boolean }[] =
      [];
    for (const p of await this.#availableProjects()) {
      const rows = await this.listThreads(p).catch(() => []);
      for (const t of rows) {
        if (t.status === 'closed') continue;
        out.push({
          id: t.id,
          title: t.title,
          project: p.kind === 'inbox' ? 'アイデア' : p.name,
          ...(t.parentId ? { parentId: t.parentId } : {}),
          ...(t.now ? { now: t.now } : {}),
          ...(t.updatedAt ? { updatedAt: t.updatedAt } : {}),
          busy: this.#sending.has(t.id),
        });
      }
    }
    return out.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  }

  // ---- 決まり（共通ルール・プロジェクトの決まりごと） ----

  /** 共通ルールの置き場（iolite-home）。ワークスペースがなければ undefined */
  async #commonRuntime(): Promise<Runtime | undefined> {
    if (!this.#opts.workspace) return undefined;
    const home = (await (await this.#ws()).get(INBOX_ID)) as ProjectRef | undefined;
    return home?.path ? this.#runtime(home) : undefined;
  }

  /** このプロジェクトのスレッドに渡す決まり */
  async #rulesFor(rt: Runtime): Promise<Rules> {
    const inbox = rt.project.kind === 'inbox';
    const home = inbox ? rt : await this.#commonRuntime().catch(() => undefined);
    const [common, project] = await Promise.all([home?.threads.rules(), hasRepo(rt.project) ? rt.threads.rules() : undefined]);
    return { ...(common ? { common } : {}), ...(project ? { project } : {}) };
  }

  /** 決まりと、OK を待っている提案（画面で見て直す） */
  async rules(project: ProjectRef): Promise<RulesView> {
    const rt = await this.#runtime(project);
    const [rules, proposals, notes] = await Promise.all([this.#rulesFor(rt), rt.threads.ruleProposals(), rt.threads.projectNotes()]);
    return {
      ...rules,
      proposals,
      notes: hasRepo(project) && notes ? noteSections(notes).map((s) => ({ title: s.title, length: s.body.length })) : [],
    };
  }

  /** 決まりを書き換える（作者が画面で直したとき） */
  async saveRules(project: ProjectRef, scope: RuleScope, text: string): Promise<void> {
    const problem = ruleLimitProblem(scope, text);
    if (problem) throw new Error(problem);
    const target = await this.#rulesTarget(project, scope);
    await this.#assertWritable(target);
    await this.#enqueue(target, () => target.threads.saveRules(text));
    this.#emitProject(target.project.id, { type: 'rules_changed' });
    void this.#save(target, `Iolite：${RULE_LABELS[scope]}を変更`);
  }

  async #rulesTarget(project: ProjectRef, scope: RuleScope): Promise<Runtime> {
    if (scope === 'project') {
      if (!hasRepo(project)) throw new Error('アイデア・タスクにはプロジェクトの決まりごとはありません。共通ルールにしてください');
      return this.#runtime(project);
    }
    const home = await this.#commonRuntime();
    if (!home) throw new Error('共通ルールの置き場（iolite-home）が設定されていません');
    return home;
  }

  /** エージェントが決まりを提案する。作者が OK するまで、決まりは変わらない */
  async proposeRule(
    fromThreadId: string,
    input: { scope: RuleScope; rule: string; replaces?: string; reason?: string },
  ): Promise<string> {
    const from = await this.#findThread(fromThreadId);
    if (!from) throw new Error('提案したスレッドが見つかりません');
    if (!input.rule.trim()) throw new Error('決まりの文が空です');
    const rt = await this.#runtime(from.project);
    const target = await this.#rulesTarget(from.project, input.scope);
    // 入れられない提案（重複・長すぎ・置き換える行がない）は、ここで断って直してもらう
    const problem = ruleLimitProblem(input.scope, applyRule(await target.threads.rules(), input));
    if (problem) throw new Error(`${problem}。短くするか、replaces で古い決まりと置き換えてください`);
    await this.#enqueue(rt, async () => {
      const rest = await rt.threads.ruleProposals();
      if (rest.some((p) => p.scope === input.scope && p.rule.trim() === input.rule.trim())) throw new Error('同じ提案が、作者の返事を待っています');
      await rt.threads.saveRuleProposals([...rest, newProposal({ ...input, threadId: fromThreadId })]);
    });
    this.#emitProject(from.project.id, { type: 'rules_changed' });
    return `${RULE_LABELS[input.scope]}への追加を提案しました。作者が OK すると入ります。返事を待たずに作業を続けてください`;
  }

  /** 提案に答える。accept なら決まりに入れる（rule で文を直せる） */
  async answerRuleProposal(project: ProjectRef, id: string, accept: boolean, rule?: string): Promise<void> {
    const rt = await this.#runtime(project);
    await this.#assertWritable(rt);
    const proposal = (await rt.threads.ruleProposals()).find((p) => p.id === id);
    if (!proposal) throw new Error('この提案は、もう答え終わっています');
    if (accept) {
      const target = await this.#rulesTarget(project, proposal.scope);
      const next = applyRule(await target.threads.rules(), { ...proposal, ...(rule?.trim() ? { rule } : {}) });
      await this.saveRules(project, proposal.scope, next);
    }
    await this.#enqueue(rt, async () =>
      rt.threads.saveRuleProposals((await rt.threads.ruleProposals()).filter((p) => p.id !== id)),
    );
    this.#emitProject(project.id, { type: 'rules_changed' });
  }

  /** 資料（取り込んだメモリーなど）を、見出しか文字で探して読む */
  async readProjectNotes(fromThreadId: string, query: string): Promise<string> {
    const from = await this.#findThread(fromThreadId);
    if (!from || !hasRepo(from.project)) return '資料はありません';
    return readNotes(await (await this.#runtime(from.project)).threads.projectNotes(), query);
  }

  /** ほかのスレッドの要約・やることリスト・最近の会話を読む */
  async readThread(threadId: string, options: { last?: number } = {}): Promise<string> {
    const found = await this.#findThread(threadId);
    if (!found) throw new Error(`スレッドが見つかりません：${threadId}`);
    const { project, meta } = found;
    const rt = await this.#runtime(project);
    const [summary, plan, log] = await Promise.all([rt.threads.summary(threadId), rt.threads.plan(threadId), rt.threads.readLog(threadId)]);
    const last = Math.min(Math.max(options.last ?? 5, 1), 30);
    const parts = [
      `# スレッド「${meta.title}」（${project.kind === 'inbox' ? 'アイデア' : project.name}）`,
      summary ? `## 要約\n\n${renderSummary(summary)}` : '## 要約\n\n（まだありません）',
      ...(plan && plan.items.length ? [`## やることリスト\n\n${formatPlan(plan)}`] : []),
      `## 最近の会話（直近 ${last} 往復）\n\n${log.length ? formatLog(lastTurns(log, last)) : '（まだありません）'}`,
    ];
    return parts.join('\n\n');
  }

  /**
   * ほかのスレッドに質問を送り、その答えを返す。相手のセッションが閉じていれば起動する。
   * やりとりは相手のスレッドの会話にも残る
   */
  async askThread(fromThreadId: string, toThreadId: string, question: string): Promise<string> {
    if (fromThreadId === toThreadId) throw new Error('自分のスレッドには聞けません');
    const to = await this.#findThread(toThreadId);
    if (!to) throw new Error(`スレッドが見つかりません：${toThreadId}`);
    if (this.#sending.has(toThreadId)) throw new Error(`「${to.meta.title}」は返答の途中です。少し待ってから聞いてください`);
    const from = await this.#findThread(fromThreadId);
    const fromLabel = from
      ? `「${from.meta.title}」（${from.project.kind === 'inbox' ? 'アイデア' : from.project.name}）`
      : '別のスレッド';
    const text =
      `【スレッド${fromLabel}からの質問】\n\n${question.trim()}\n\n` +
      '（Iolite のほかのスレッドからの問い合わせです。必要なことは省かずに、要点だけを簡潔に答えてください。' +
      '調べるのは答えに要る分だけにし、前置きや繰り返しは書かないでください。' +
      'この問い合わせのためにファイルを変えたりコミットしたりはしないでください）';
    const texts: string[] = [];
    let error: string | undefined;
    const off = this.on((e) => {
      if (e.threadId !== toThreadId) return;
      if (e.event.type === 'assistant_text') texts.push(e.event.text);
      if (e.event.type === 'error') error = e.event.message;
    });
    try {
      this.#emit(to.project.id, toThreadId, { type: 'external_message', text: question.trim(), from: fromLabel });
      await this.send(to.project, toThreadId, text);
    } finally {
      off();
    }
    if (texts.length === 0) throw new Error(error ?? `「${to.meta.title}」から答えがありませんでした`);
    return texts.join('\n\n');
  }

  /** アーカイブしたスレッド（この端末にフォルダがあるプロジェクトのもの。新しい順） */
  async listArchivedThreads(): Promise<{ projectId: string; projectName: string; thread: ThreadRow }[]> {
    const out: { projectId: string; projectName: string; thread: ThreadRow }[] = [];
    for (const p of await this.listProjects()) {
      if (!p.path) continue;
      const rows = await this.listThreads({ id: p.id, name: p.name, path: p.path, kind: p.kind }).catch(() => []);
      for (const thread of rows) {
        if (thread.status === 'closed') out.push({ projectId: p.id, projectName: p.kind === 'inbox' ? 'アイデア' : p.name, thread });
      }
    }
    return out.sort((a, b) => (b.thread.updatedAt ?? '').localeCompare(a.thread.updatedAt ?? ''));
  }

  async deleteThread(project: ProjectRef, threadId: string): Promise<void> {
    const rt = await this.#runtime(project);
    await this.#assertWritable(rt);
    const existing = this.#sessions.get(threadId);
    if (existing?.session.busy) throw new Error('返答の途中は削除できません。止めてから削除してください');
    if (existing) {
      this.#sessions.delete(threadId);
      await existing.session.close();
    }
    const meta = await rt.threads.meta(threadId);
    await this.#enqueue(rt, () => rt.threads.remove(threadId));
    // 端末ローカルの一時ファイル（再開パケット・添付）も消す
    await rm(path.join(this.#opts.runtimeDir, threadId), { recursive: true, force: true }).catch(() => undefined);
    await this.#save(rt, `Iolite：スレッド「${meta?.title ?? threadId}」を削除`);
  }

  async loadHistory(project: ProjectRef, threadId: string): Promise<LogEntry[]> {
    const { threads } = await this.#runtime(project);
    return threads.readLog(threadId);
  }

  /**
   * スレッドの作業フォルダ。
   * - アイデア：Iolite のフォルダの ideas（リポジトリはまだない）
   * - タスク：選んだフォルダ。選んでいなければ「タスク」の中に作る（create が false なら作らず、作る場所を返す）
   * - 作業場所（ブランチ）が付いたスレッド：その worktree（なければ作る・取り出す）
   * - 相談だけのスレッド：プロジェクトのルート
   */
  async #cwdFor(rt: Runtime, threadId: string, create = true): Promise<string> {
    if (rt.project.kind === 'inbox') {
      const dir = path.join(ideasBase(this.#base()), threadId);
      // 前の置き場（一時フォルダ）で始めたものは、フォルダを移すまでそのまま使う
      const old = path.join(this.#oldIdeas(), threadId);
      if (!existsSync(dir) && existsSync(old)) return old;
      if (create) await mkdir(dir, { recursive: true });
      return dir;
    }
    const meta = await rt.threads.meta(threadId);
    if (rt.project.kind === 'task') {
      if (meta?.folder) {
        const folder = this.#now(meta.folder);
        if (create && !existsSync(folder)) throw new Error(`作業フォルダが見つかりません：${folder}。入力欄の下のフォルダから選び直してください`);
        return folder;
      }
      const base = taskBase(this.#base());
      if (!create || !meta) return base;
      const dir = await createTaskFolder(base, meta.title === DEFAULT_THREAD_TITLE ? '' : meta.title);
      await this.#enqueue(rt, () => rt.threads.saveMeta({ ...meta, folder: dir }));
      return dir;
    }
    if (meta?.branch) return ensureWorktree(rt.project.path, threadId);
    return (meta && this.#threadFolder(meta)) ?? rt.project.path;
  }

  /** 差分パネル・ターミナルで使う、スレッドの作業フォルダ（スレッドを指定しなければプロジェクトのルート） */
  async threadCwd(project: ProjectRef, threadId?: string): Promise<string> {
    if (!threadId) {
      if (project.kind === 'task') return taskBase(this.#base());
      return project.kind === 'inbox' ? ideasBase(this.#base()) : project.path;
    }
    // 見るだけなので、タスクのフォルダはまだ作らない
    return this.#cwdFor(await this.#runtime(project), threadId, false);
  }

  async #session(rt: Runtime, threadId: string, createFolder = true): Promise<ThreadSession> {
    const existing = this.#sessions.get(threadId);
    if (existing) return existing.session;
    const { project, threads } = rt;
    const createAgent: AgentFactory =
      this.#opts.createAgent ??
      ((launch) =>
        launch.agent === 'antigravity'
          ? new AntigravitySession({
              cwd: launch.cwd,
              appendSystemPromptFile: launch.appendSystemPromptFile,
              mcpConfigPath: launch.mcpConfigPath,
              run: launch.run,
              addDirs: launch.addDirs,
              allowedTools: launch.allowedTools,
              // 契約のプランは端末に覚えておき、ステータスバーに出す
              onTier: (name) => this.#saveAgyPlan(name),
            })
          : new ClaudeCodeSession({
              ...launch,
              permissionMode: launch.run.permissionMode,
              model: launch.run.model ?? this.#opts.model,
              effort: launch.run.effort,
              name: launch.sessionName,
            }));
    const cwd = await this.#cwdFor(rt, threadId, createFolder);
    const session = new ThreadSession({
      threads,
      threadId,
      cwd,
      projectRoot: hasRepo(project) ? project.path : cwd,
      mcpServer: this.#opts.mcpServer,
      runtimeDir: this.#opts.runtimeDir,
      extraAllowedTools: this.#opts.extraAllowedTools,
      // セッションの一覧で、どのプロジェクトのどのスレッドかが分かる名前にする
      sessionNamePrefix: `Iolite：${project.kind === 'inbox' ? 'アイデア' : project.name}／`,
      settings: this.#opts.settings,
      extraSection: (project.kind === 'task' ? TASK_SECTION : '') + movedSection(cwd, this.#openWorkspace?.earlierPaths(cwd) ?? []),
      rules: () => this.#rulesFor(rt),
      sessionExists: (id, at) => existsSync(path.join(claudeStoreDirFor(at), `${id}.jsonl`)),
      createAgent,
      onFollowUp: () => void this.#receiveFollowUp(project, threadId).catch(() => undefined),
    });
    session.on((event) => this.#emit(project.id, threadId, event));
    this.#sessions.set(threadId, { projectId: project.id, session });
    return session;
  }

  /** 作者の発言を送る。返答・要約の更新・入れ替えが終わるまで待つ（失敗は error イベントでも伝える） */
  async send(project: ProjectRef, threadId: string, text: string, attachments: readonly Attachment[] = []): Promise<void> {
    const rt = await this.#runtime(project);
    const { threads } = rt;
    // 返答の途中なら、待ちに入れる（区切りで取り込まれるか、終わったあとに送る）
    if (this.#sending.has(threadId)) {
      if (attachments.length > 0) throw new Error('返答の途中は添付を送れません。終わってから送ってください');
      const session = await this.#session(rt, threadId);
      session.queue(text);
      return;
    }
    if (this.#cliUpdating) throw new Error('Claude Code を更新しています。終わってから送ってください');
    await this.#working(project, rt, threadId, async () => {
      // 最初の発言でタイトルを付ける（タスクのフォルダの名前にも使うので、セッションより先に）。アーカイブしたスレッドに送ったら戻す
      const meta = await threads.meta(threadId);
      if (meta?.status === 'closed') {
        meta.status = 'active';
        await threads.saveMeta(meta);
        this.#emit(project.id, threadId, { type: 'thread_updated', thread: await this.#row(threads, meta) });
      }
      if (meta && meta.title === DEFAULT_THREAD_TITLE) {
        const firstLine = text.trim().split(/\r?\n/)[0] || attachments[0]?.name || '';
        meta.title = firstLine.length > 40 ? `${firstLine.slice(0, 40)}…` : firstLine || DEFAULT_THREAD_TITLE;
        await threads.saveMeta(meta);
      }
      const session = await this.#session(rt, threadId);
      await session.send(text, attachments);
    });
  }

  /** 裏の作業が終わって、エージェントが自分から始めた続きの返答を受け取る（作業中なら、そのまま続きで受け取られる） */
  async #receiveFollowUp(project: ProjectRef, threadId: string): Promise<void> {
    if (this.#sending.has(threadId)) return;
    const session = this.#sessions.get(threadId)?.session;
    if (!session) return;
    const rt = await this.#runtime(project);
    if (this.#sending.has(threadId) || !session.hasFollowUp) return;
    await this.#working(project, rt, threadId, () => session.receiveFollowUp());
  }

  /** 「返答中」にして作業し、終わったら作業ブランチと一覧の行を合わせる（失敗は error イベントで伝える） */
  async #working(project: ProjectRef, rt: Runtime, threadId: string, work: () => Promise<void>): Promise<void> {
    const { threads } = rt;
    this.#sending.add(threadId);
    this.#emit(project.id, threadId, { type: 'busy', busy: true });
    let failed = false;
    try {
      await this.#assertWritable(rt);
      await work();
    } catch (err) {
      failed = true;
      this.#emit(project.id, threadId, { type: 'error', message: (err as Error).message });
    } finally {
      const meta = await threads.meta(threadId);
      // プロジェクトのフォルダで作業するスレッドは、返答が終わったときのブランチを作業ブランチにする（Claude が切り替えたら追う）
      if (meta && !meta.branch && hasRepo(project)) {
        const folder = this.#threadFolder(meta);
        const branch = folder ? (await headOf(folder)).name : await this.currentBranch(project);
        if (branch && (branch !== meta.workBranch || meta.branchMoved)) {
          meta.workBranch = branch;
          delete meta.branchMoved;
          await threads.saveMeta(meta);
        }
        // マージしてブランチが変わったなら、同じ作業ブランチのほかのスレッドもマージ先へ移す
        if (branch) await this.#followMerges(rt, branch, threadId).catch(() => undefined);
      }
      if (meta) this.#emit(project.id, threadId, { type: 'thread_updated', thread: await this.#row(threads, meta) });
      this.#sending.delete(threadId);
      this.#emit(project.id, threadId, { type: 'busy', busy: false });
    }
    // 片付けの間に続きの返答が始まっていたら、続けて受け取る
    if (!failed && this.#sessions.get(threadId)?.session.hasFollowUp) await this.#receiveFollowUp(project, threadId);
  }

  /** 開いているスレッドのプロジェクト */
  projectOf(threadId: string): string | undefined {
    return this.#sessions.get(threadId)?.projectId;
  }

  respondPermission(threadId: string, requestId: string, decision: PermissionDecision): void {
    this.#sessions.get(threadId)?.session.respondPermission(requestId, decision);
  }

  /** 権限のモード・モデル・思考の量を変える（モードは返答中でもすぐ効く） */
  async setRunSettings(project: ProjectRef, threadId: string, patch: Partial<RunSettings>): Promise<RunSettings> {
    const rt = await this.#runtime(project);
    await this.#assertWritable(rt);
    const known = this.#sessions.has(threadId);
    const session = await this.#session(rt, threadId, false);
    const run = await session.updateRun(normalizePatch(patch));
    // フォルダが決まる前のタスクは、設定だけ覚えて、最初の発言のときにフォルダを作って始める
    if (!known && project.kind === 'task') this.#sessions.delete(threadId);
    return run;
  }

  /** 返答を止める。まだ受け取られていない待ちの発言は取り下げ、その文を返す（入力欄に戻すため） */
  async interrupt(threadId: string): Promise<string[]> {
    return (await this.#sessions.get(threadId)?.session.interrupt()) ?? [];
  }

  /** 返答の途中に送った発言を取り下げる（もう取り込まれていたら cancelled: false） */
  async cancelQueued(threadId: string, id: string): Promise<{ cancelled: boolean; text?: string }> {
    return (await this.#sessions.get(threadId)?.session.cancelQueued(id)) ?? { cancelled: false };
  }

  /** 待ちの発言を、いまの作業を止めてすぐに読ませる */
  async sendQueuedNow(threadId: string): Promise<boolean> {
    return (await this.#sessions.get(threadId)?.session.sendQueuedNow()) ?? false;
  }

  // ---- Claude（デスクトップアプリ）からの取り込み ----

  /** 最後に読んだセッションの一覧（取り込むときに使う） */
  #claudeSessions = new Map<string, ClaudeSessionInfo>();

  /**
   * 取り込める Claude のセッションを、作業フォルダごとにまとめて返す。
   * 取り込み済みかどうかは、開いているプロジェクトのぶんだけ分かる（他は取り込むときに重複を除く）
   */
  async listClaudeImports(): Promise<ClaudeImportGroup[]> {
    const sessions = await scanClaudeSessions(this.#opts.claudeProjectsDir, {
      includeTemporary: this.#opts.claudeIncludeTemporary,
    });
    this.#claudeSessions = new Map(sessions.map((s) => [s.sessionId, s]));
    // ワークスペースがなくても一覧は出す（どのプロジェクトにも結び付かないだけ）
    const projects = (await this.listProjects().catch(() => [] as ProjectListing[])).filter(
      (p) => p.kind === 'project' && p.path,
    );
    const groups = new Map<string, ClaudeImportGroup>();
    for (const s of sessions) {
      const key = folderKey(s.cwd);
      let group = groups.get(key);
      if (!group) {
        const project = projects.find((p) => this.#folderKeys(p.path!).includes(key));
        const memory = await readClaudeMemory(s.storeDir);
        group = {
          cwd: s.cwd,
          ...(project ? { projectId: project.id, projectName: project.name } : {}),
          hasMemory: !!memory,
          memoryImported: false,
          sessions: [],
        };
        groups.set(key, group);
      }
      group.sessions.push({
        sessionId: s.sessionId,
        title: s.title,
        firstPrompt: s.firstPrompt,
        lastAt: s.lastAt,
        imported: false,
        ...(s.branch ? { branch: s.branch } : {}),
      });
    }
    // 開いているプロジェクトは、取り込み済みのものに印を付ける
    for (const group of groups.values()) {
      const rt = group.projectId ? await this.#runtimes.get(group.projectId)?.catch(() => undefined) : undefined;
      if (!rt) continue;
      const imported = new Set((await rt.threads.list()).map((m) => m.importedFrom).filter(Boolean));
      for (const s of group.sessions) s.imported = imported.has(s.sessionId);
      group.memoryImported = hasImportedMemory(await rt.threads.projectNotes());
    }
    return [...groups.values()];
  }

  /** 取り込みの一覧に出たフォルダを、プロジェクトとして追加する（一覧にないフォルダは受けない） */
  async addClaudeImportFolder(folder: string, options: { copy?: boolean } = {}): Promise<ProjectListing> {
    const known = [...this.#claudeSessions.values()].find((s) => folderKey(s.cwd) === folderKey(folder));
    if (!known) throw new Error('一覧にないフォルダです。一覧を開き直してください');
    return this.addProjectFolder(known.cwd, options);
  }

  /** フォルダを見分ける文字列。移した・写したフォルダなら、前の場所のものも */
  #folderKeys(folder: string): string[] {
    return [folder, ...(this.#openWorkspace?.earlierPaths(folder) ?? [])].map(folderKey);
  }

  /**
   * 選んだセッションをスレッドとして取り込む。1つにつき1つのスレッドを作り、
   * 最初の送信で元のセッションを続きから開く。memory なら、そのフォルダのメモリーを project.md に写す
   */
  async importClaudeSessions(
    project: ProjectRef,
    sessionIds: readonly string[],
    options: { memory?: boolean; orient?: boolean } = {},
  ): Promise<ThreadRow[]> {
    if (!hasRepo(project)) throw new Error('アイデア・タスクには取り込めません。プロジェクトを選んでください');
    const rt = await this.#runtime(project);
    await this.#assertWritable(rt);
    const picked = sessionIds.map((id) => {
      const s = this.#claudeSessions.get(id);
      if (!s) throw new Error('セッションが見つかりません。一覧を開き直してください');
      if (!this.#folderKeys(project.path).includes(folderKey(s.cwd))) throw new Error(`「${s.title}」は別のフォルダのセッションです`);
      return s;
    });
    // 途中で作業フォルダを変えたセッションは、記録が元のフォルダの側にある。
    // 続きから開くときに Claude Code が見つけられるよう、プロジェクトのフォルダの側にも写しておく
    const targetDir = claudeStoreDirFor(project.path, this.#opts.claudeProjectsDir);
    for (const s of picked) {
      const target = path.join(targetDir, `${s.sessionId}.jsonl`);
      if (path.resolve(s.storeDir) === path.resolve(targetDir) || existsSync(target)) continue;
      await mkdir(targetDir, { recursive: true });
      await copyFile(path.join(s.storeDir, `${s.sessionId}.jsonl`), target);
    }
    const already = new Set((await rt.threads.list()).map((m) => m.importedFrom).filter(Boolean));
    const rows = await this.#enqueue(rt, async () => {
      const out: ThreadRow[] = [];
      // 古いものから作る（一覧では新しいものが上に来る）
      for (const s of [...picked].reverse()) {
        if (already.has(s.sessionId)) continue;
        const meta = await rt.threads.create({ title: s.title, importedFrom: s.sessionId, workBranch: s.branch });
        const state = await rt.threads.state(meta.id);
        await rt.threads.saveState(meta.id, { ...state, importSessionId: s.sessionId });
        out.push(await this.#row(rt.threads, meta));
      }
      const storeDir = picked[0]?.storeDir ?? [...this.#claudeSessions.values()].find((s) => folderKey(s.cwd) === folderKey(project.path))?.storeDir;
      if (options.memory && storeDir) {
        const memory = await readClaudeMemory(storeDir);
        if (memory) {
          const notes = await rt.threads.projectNotes();
          await rt.threads.saveProjectNotes(mergeMemoryIntoNotes(notes, memory, new Date().toISOString().slice(0, 10)));
        }
      }
      return out;
    });
    await this.#save(rt, 'Iolite：Claude のセッションを取り込み');
    // 取り込んだら、状況を整理させる最初の1通を送る（利用上限を一度に使いすぎないよう、1つずつ順に）
    if (options.orient && rows.length) {
      void (async () => {
        for (const row of rows) await this.send(project, row.id, ORIENT_PROMPT).catch(() => undefined);
      })();
    }
    return rows;
  }

  // ---- エージェントのログイン状態 ----

  /** Claude Code CLI のログイン状態（ログインそのものは CLI が行う） */
  /**
   * 利用上限（5時間・7日の枠）。動いているセッションがあればそこに問い合わせ（軽い）、
   * なければ CLI を短く起動して取る。重なった呼び出しは1回にまとめる
   */
  usage(): Promise<RateLimitWindow[]> {
    // CLI を更新しているあいだは起動しない（Windows では、動いている実行ファイルを置き換えられない）
    if (this.#cliUpdating) return Promise.resolve([]);
    this.#usageInFlight ??= (async () => {
      try {
        for (const { session } of this.#sessions.values()) {
          const windows = await session.usage().catch(() => undefined);
          if (windows && windows.length > 0) return windows;
        }
        return await fetchClaudeUsage();
      } finally {
        this.#usageInFlight = undefined;
      }
    })();
    return this.#usageInFlight;
  }
  #usageInFlight: Promise<RateLimitWindow[]> | undefined;

  #cliUpdating = false;

  /** Claude Code CLI に新しい版があるか */
  checkCli(): Promise<CliVersionInfo> {
    return checkClaudeCli();
  }

  /**
   * Claude Code CLI を更新する。動いているセッションは閉じる（次の送信で、要約から新しい CLI で始まる）。
   * 返答の途中のスレッドがあれば断る
   */
  async updateCli(): Promise<CliVersionInfo> {
    if (this.#cliUpdating) throw new Error('Claude Code を更新しています');
    if (this.#sending.size > 0) throw new Error('返答の途中のスレッドがあります。終わってから更新してください');
    this.#cliUpdating = true;
    try {
      const projectIds = new Set([...this.#sessions.values()].map((s) => s.projectId));
      for (const id of projectIds) await this.#closeSessions(id);
      return await updateClaudeCli();
    } finally {
      this.#cliUpdating = false;
    }
  }

  agentStatus(): Promise<AgentAuthStatus> {
    return claudeAuthStatus();
  }

  // ---- 作業場所 ----

  /** 「ここで実装を始める」：スレッドに作業場所（ブランチと worktree）を付け、セッションを入れ替える */
  async startImplementation(project: ProjectRef, threadId: string): Promise<ThreadRow> {
    if (!hasRepo(project)) throw new Error('アイデア・タスクのスレッドは、新しいプロジェクトを作ってから実装を始めます');
    const rt = await this.#runtime(project);
    await this.#assertWritable(rt);
    const meta = await rt.threads.meta(threadId);
    if (!meta) throw new Error(`スレッドが見つかりません: ${threadId}`);
    if (!meta.branch) {
      await ensureWorktree(project.path, threadId);
      meta.branch = `iolite/${threadId}`;
      await rt.threads.saveMeta(meta);
      // タスクの区切り：要約を更新させてからセッションを入れ替える（次は worktree で起動する）
      const existing = this.#sessions.get(threadId);
      if (existing) {
        this.#sessions.delete(threadId);
        await existing.session.swap('task_boundary').catch(() => undefined);
        await existing.session.close();
      }
      await this.#save(rt, `Iolite：スレッド「${meta.title}」のブランチを分ける`);
    }
    const row = await this.#row(rt.threads, meta);
    this.#emit(project.id, threadId, { type: 'thread_updated', thread: row });
    return row;
  }

  /** スレッドのないところから、新しいプロジェクトを作る */
  async createProject(options: NewProjectOptions): Promise<ProjectListing> {
    if (options.place.kind === 'task') throw new Error('作業フォルダを選んでください');
    await this.#assertWritable(await this.#runtime(await this.getProject(INBOX_ID)));
    return (await this.#makeProject(options, await this.#checkNewProject(options), '')).listing;
  }

  /** 何かを作る前に、できるかを確かめる。すでにあるフォルダを使うなら、その様子を返す */
  async #checkNewProject(options: NewProjectOptions, taskFolder?: FolderInfo): Promise<FolderInfo | undefined> {
    const { branch, place, repoName } = options;
    const problem = validateBranchName(branch) ?? (place.kind === 'new' ? validateProjectName(place.name) : undefined);
    if (problem) throw new Error(problem);
    const existing = place.kind === 'existing' ? await inspectFolder(place.folder) : place.kind === 'task' ? taskFolder : undefined;
    if (existing && samePath(existing.path, (await this.#ws()).homePath)) throw new Error('Iolite のセーブデータのフォルダは、プロジェクトにできません');
    if (existing?.containsRepos) {
      throw new Error('中に別のリポジトリがあるフォルダは、プロジェクトにできません。専用のフォルダを新しく作ってください');
    }
    if (options.github && existing && !existing.hasRemote) {
      const bad = validateProjectName(repoName ?? existing.name);
      if (bad) throw new Error(`GitHub のリポジトリ名にできません（${repoName ?? existing.name}）：${bad}`);
    }
    if (existing?.isRepo && existing.dirty && existing.current !== branch) {
      throw new Error('コミットしていない変更があるため、ブランチを切り替えられません。いまのブランチを使うか、変更を片付けてください');
    }
    return existing;
  }

  /** フォルダとリポジトリを用意し、一覧に登録して、選んだブランチにする */
  async #makeProject(
    options: NewProjectOptions,
    existing: FolderInfo | undefined,
    description: string,
    prepared?: (dir: string) => Promise<void>,
  ): Promise<{ listing: ProjectListing; ref: ProjectRef; rt: Runtime }> {
    const { place, github } = options;
    let dir: string;
    if (existing) {
      dir = existing.path;
      const name = options.repoName ?? existing.name;
      if (!existing.isRepo) await initRepository(dir, { name, description, github });
      else if (github && !existing.hasRemote) await publishRepository(dir, name);
    } else {
      if (place.kind !== 'new') throw new Error('フォルダを選んでください');
      dir = await createRepository({ name: place.name, parentDir: place.parentDir ?? projectsBase(this.#base()), description, github });
    }
    await prepared?.(dir);
    const listing = await this.addProjectFolder(dir);
    const ref = await this.getProject(listing.id);
    const rt = await this.#runtime(ref);
    await this.#assertWritable(rt);
    await this.#useBranch(ref, options.branch);
    return { listing, ref, rt };
  }

  /**
   * アイデア・タスクのスレッドをプロジェクトにする。新しいフォルダを作るか、すでにあるフォルダを使い
   * （リポジトリでなければ初期化する）、一覧に登録し、選んだブランチにして、スレッドを移す。
   * 作業はプロジェクトのフォルダでそのまま行う（専用のブランチには分けない）
   */
  async createProjectFromInbox(threadId: string, options: NewProjectOptions): Promise<{ project: ProjectListing; thread: ThreadRow }> {
    const tasks = await this.#runtime(await this.getProject(TASKS_ID));
    const taskMeta = await tasks.threads.meta(threadId);
    const source = taskMeta ? tasks : await this.#runtime(await this.getProject(INBOX_ID));
    const from = taskMeta ? 'タスク' : 'アイデア';
    await this.#assertWritable(source);
    const meta = taskMeta ?? (await source.threads.meta(threadId));
    if (!meta) throw new Error(`スレッドが見つかりません: ${threadId}`);
    if (this.#sending.has(threadId)) throw new Error('返答の途中です。終わってから変更してください');

    // 何かを作る前に、できるかを確かめる
    const { place } = options;
    const taskFolder = taskMeta
      ? await this.taskFolder(threadId).catch((err: unknown) => {
          // 別のリポジトリの中など。そのフォルダを使わないなら差し支えない
          if (place.kind === 'task') throw err;
          return undefined;
        })
      : undefined;
    if (place.kind === 'task' && !taskFolder) throw new Error('作業フォルダがありません。新しいフォルダを作るか、フォルダを選んでください');
    const existing = await this.#checkNewProject(options, taskFolder);

    // 元のセッションは、要約を更新させてから閉じる
    const running = this.#sessions.get(threadId);
    if (running) {
      this.#sessions.delete(threadId);
      await running.session.swap('task_boundary').catch(() => undefined);
      await running.session.close();
    }

    const summary = await source.threads.summary(threadId);
    const { listing, ref, rt } = await this.#makeProject(options, existing, summary?.sections['目的'] || meta.title, async (dir) => {
      // 自動のフォルダに作ったファイルは、新しいフォルダに写す（作者が選んだフォルダのものには触れない）
      if (place.kind === 'new' && taskFolder?.auto) await copyTaskFiles(taskFolder.path, dir);
    });

    // スレッドをプロジェクトへ移す（タスクの作業フォルダの記録は、プロジェクトのフォルダに置き換わる）
    await this.#enqueue(source, async () => {
      await source.threads.copyTo(rt.threads, threadId);
      await source.threads.remove(threadId);
    });
    const moved: ThreadMeta = { ...meta, workBranch: options.branch };
    delete moved.folder;
    await this.#enqueue(rt, () => rt.threads.saveMeta(moved));
    await this.#save(source, `Iolite：スレッド「${meta.title}」をプロジェクト「${listing.name}」へ移動`);
    await this.#save(rt, `Iolite：スレッド「${meta.title}」を${from}から移動`);

    const thread = await this.#row(rt.threads, moved);
    this.#emit(ref.id, threadId, { type: 'thread_updated', thread });
    return { project: listing, thread };
  }

  /** プロジェクトのフォルダをそのブランチにする。なければ、いまのところから作る */
  async #useBranch(project: ProjectRef, branch: string): Promise<void> {
    const info = await inspectFolder(project.path);
    if (info.current === branch) return;
    if (!info.branches.includes(branch)) {
      for (const entry of this.#sessions.values()) {
        if (entry.projectId === project.id && entry.session.busy) {
          throw new Error('このプロジェクトで返答の途中のスレッドがあります。終わってから試してください');
        }
      }
      await git(project.path, ['switch', '-q', '-c', branch]);
      return;
    }
    await this.switchBranch(project, branch);
  }

  // ---- 差分パネル（スレッドの作業フォルダで見る） ----

  async listChanges(project: ProjectRef, threadId?: string): Promise<FileChange[]> {
    const cwd = await this.threadCwd(project, threadId);
    // アイデアなど、git リポジトリでないフォルダには変更の一覧がない
    if (!existsSync(cwd) || project.kind === 'inbox' || (project.kind === 'task' && !(await isGitFolder(cwd)))) return [];
    return listChanges(cwd);
  }

  async fileDiff(project: ProjectRef, file: string, threadId?: string): Promise<string> {
    return fileDiff(await this.threadCwd(project, threadId), file);
  }

  async acceptChange(project: ProjectRef, file: string, threadId?: string): Promise<void> {
    return acceptChange(await this.threadCwd(project, threadId), file);
  }

  async revertChange(project: ProjectRef, file: string, threadId?: string): Promise<void> {
    return revertChange(await this.threadCwd(project, threadId), file);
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
