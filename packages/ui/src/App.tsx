import {
  AlertCircle,
  Bot,
  FileDiff,
  FolderOpen,
  GitBranch,
  Globe,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  ShieldOff,
  SquareTerminal,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { chatsReducer, initialChat, onlyQuestions, pendingPermissions } from './chat-state.ts';
import { AgentIcon, agentLabelOf } from './components/AgentIcon.tsx';
import { AnnotateDialog } from './components/AnnotateDialog.tsx';
import { ArchiveDialog } from './components/ArchiveDialog.tsx';
import { BranchDialog } from './components/BranchDialog.tsx';
import { ParentDialog } from './components/ParentDialog.tsx';
import { FolderDialog } from './components/FolderDialog.tsx';
import { BrowserPanel } from './components/BrowserPanel.tsx';
import { type LinkActions, LinkActionsContext } from './components/ChatLink.tsx';
import { ImportDialog } from './components/ImportDialog.tsx';
import { SetupWizard } from './components/SetupWizard.tsx';
import type {
  AgentAuthStatus,
  AgentKind,
  AgyModelInfo,
  AgyUsageGroup,
  ClaudeModelInfo,
  CliVersionInfo,
  RulesView,
  HostProjectEvent,
  IoliteClient,
  LockView,
  PermissionDecision,
  PermissionMode,
  FolderHead,
  NewProjectOptions,
  ProjectListing,
  ServerState,
  RateLimitWindow,
  RunSettings,
  StagedAttachment,
  TaskFolderInfo,
  CloseAction,
  ThemeName,
  ThreadRow,
  UpdateState,
} from './client.ts';
import { IoliteFolderDialog } from './components/IoliteFolderDialog.tsx';
import { AppMenu } from './components/AppMenu.tsx';
import { Chat, type ChatHeaderProps, CwdContext } from './components/Chat.tsx';
import { VisualFrameContext } from './components/VisualCard.tsx';
import { ConfirmProvider, useConfirm } from './components/ConfirmDialog.tsx';
import { DiffPanel } from './components/DiffPanel.tsx';
import { RuleProposalBanner, RulesDialog } from './components/RulesDialog.tsx';
import { CloneDialog } from './components/CloneDialog.tsx';
import { ConnectionBanner, ServerDialog } from './components/ServerDialog.tsx';
import { LockBanner, lockWritable } from './components/LockBanner.tsx';
import { NewTaskDialog } from './components/NewTaskDialog.tsx';
import { NewProjectDialog } from './components/NewProjectDialog.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { clamp, Splitter, usePersistentWidth, useWindowWidth } from './components/Splitter.tsx';
import { SideFooter } from './components/SideFooter.tsx';
import { SubagentPanel } from './components/SubagentPanel.tsx';
import { TerminalPanel } from './components/TerminalPanel.tsx';
import { relativeTime } from './format.ts';
import { moveInOrder, sortByOrder } from './thread-order.ts';
import { viewStore } from './view-store.ts';
import './styles.css';

type PanelTab = 'diff' | 'terminal' | 'browser' | 'subagents';

/** 列の幅（px）。最低幅より細くはしない。中央のチャットも最低幅を守る */
const SIDE = { default: 268, min: 200, max: 480 };
const PANEL = { default: 440, min: 320 };
const CENTER_MIN = 360;
type SyncEvent = Extract<HostProjectEvent['event'], { type: 'sync' }>;

export interface AppProps {
  client: IoliteClient;
  /** セッションを切り替えるしきい値（表示用） */
  swapThreshold?: number;
}

/** セーブデータが変わる出来事（次の保存まで「同期待ち」にする） */
const SAVED_EVENTS: ReadonlySet<string> = new Set(['busy', 'thread_updated', 'summary_updated', 'plan_updated', 'run_settings']);

const toggleIn = (set: ReadonlySet<string>, id: string, on: boolean): ReadonlySet<string> => {
  if (set.has(id) === on) return set;
  const next = new Set(set);
  if (on) next.add(id);
  else next.delete(id);
  return next;
};

/** パスの区切りを見て、親フォルダを返す（アイデアの隣にプロジェクトを作るため） */
const parentOf = (p: string) => p.replace(/[\\/][^\\/]*$/, '');

const NO_THREADS: ThreadRow[] = [];

/** 端末に覚えておいた JSON を読む（壊れていれば undefined） */
function readJson<T>(key: string): T | undefined {
  try {
    const raw = viewStore.getItem(key);
    return raw ? (JSON.parse(raw) as T) : undefined;
  } catch {
    return undefined;
  }
}

function AppInner({ client, swapThreshold = 0.4 }: AppProps) {
  const confirm = useConfirm();
  const [projects, setProjects] = useState<ProjectListing[]>([]);
  const [projectId, setProjectId] = useState<string>();
  /** プロジェクトごとのスレッド一覧（左パネルで展開したものだけ読む） */
  const [threadsByProject, setThreadsByProject] = useState<Record<string, ThreadRow[]>>({});
  /** 左パネルで展開しているプロジェクト（端末に覚えておく） */
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set(readJson<string[]>('iolite.expanded') ?? []));
  /** プロジェクトの並び（ドラッグで変えられる。端末に覚えておく） */
  const [projectOrder, setProjectOrder] = useState<string[]>(() => readJson<string[]>('iolite.projectOrder') ?? []);
  /** プロジェクトごとのスレッドの並び（ドラッグで変えられる。端末に覚えておく） */
  const [threadOrder, setThreadOrder] = useState<Record<string, string[]>>(
    () => readJson<Record<string, string[]>>('iolite.threadOrder') ?? {},
  );
  const [threadId, setThreadId] = useState<string>();
  const [chats, dispatch] = useReducer(chatsReducer, {});
  const [busyThreads, setBusyThreads] = useState<ReadonlySet<string>>(new Set());
  const [unreadThreads, setUnreadThreads] = useState<ReadonlySet<string>>(new Set());
  const [erroredThreads, setErroredThreads] = useState<ReadonlySet<string>>(new Set());
  const [rateLimits, setRateLimits] = useState<RateLimitWindow[]>([]);
  // 利用上限を取りに行く：起動したとき・1分ごと（ウィンドウが見えている間）・ウィンドウに戻ったとき・
  // 詳細を開いたとき・返答が終わったとき。返答の途中に届いたものでも更新される
  const refreshUsage = useCallback(() => {
    void client
      .agentUsage?.()
      .then((w) => w.length > 0 && setRateLimits(w))
      .catch(() => undefined);
  }, [client]);
  useEffect(() => {
    if (!client.agentUsage) return;
    refreshUsage();
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') refreshUsage();
    }, 60_000);
    window.addEventListener('focus', refreshUsage);
    return () => {
      clearInterval(t);
      window.removeEventListener('focus', refreshUsage);
    };
  }, [client, refreshUsage]);
  const [error, setError] = useState<string>();
  /** 右パネルで開いているタブ（閉じていれば undefined） */
  const [panel, setPanel] = useState<PanelTab>();
  /** 右のパネルで見ているサブエージェント（選んでいなければ、動いているもの） */
  const [subagentId, setSubagentId] = useState<string>();
  /** ターミナルを一度でも開いたか（開いたら、タブを切り替えても中身を残す） */
  const [terminalOpened, setTerminalOpened] = useState(false);
  /** 差分を読み直すきっかけ（返答が終わるたびに増やす） */
  const [diffRefresh, setDiffRefresh] = useState(0);
  const [diffCount, setDiffCount] = useState<number>();
  /** スレッドごとの入力中の文 */
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  /** スレッドごとの、送る前の添付 */
  const [attached, setAttached] = useState<Record<string, StagedAttachment[]>>({});
  /** プロジェクトごとのロック・同期の状態 */
  const [locks, setLocks] = useState<Record<string, LockView>>({});
  const [syncs, setSyncs] = useState<Record<string, SyncEvent>>({});
  /** まだ GitHub に送っていない変更があるプロジェクト */
  const [unsynced, setUnsynced] = useState<Record<string, boolean>>({});
  const [lockWorking, setLockWorking] = useState(false);
  /** 実装の開始・プロジェクトへの変更の処理中 */
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  /** プロジェクトにするタスクの作業フォルダ */
  const [taskFolder, setTaskFolder] = useState<TaskFolderInfo>();
  /** アプリの名前と版（開発版は「Iolite Dev」と出す） */
  const [appInfo, setAppInfo] = useState<{ name: string; version: string; dev: boolean }>();
  useEffect(() => {
    void client.appInfo?.().then(setAppInfo).catch(() => undefined);
  }, [client]);
  /** アプリの更新の状態と、「最新版です」を出すか（メニューから確かめた直後だけ） */
  const [update, setUpdate] = useState<UpdateState>();
  const [showLatest, setShowLatest] = useState(false);
  /** プロジェクトのフォルダでいま使っているブランチ（チャットの見出しに出す） */
  const [rootHead, setRootHead] = useState<Record<string, FolderHead | undefined>>({});
  /** フォルダのブランチ（ブランチに乗っていなければ、同じコミットを指すブランチ） */
  const rootBranchOf = (pid: string | undefined) => (pid ? rootHead[pid]?.name : undefined);
  /** フォルダの位置を読み直す */
  const refreshRootHead = useCallback(
    (pid: string) => {
      if (!client.currentBranch) return;
      void client
        .currentBranch(pid)
        .then((h) =>
          setRootHead((m) => (m[pid]?.name === h.name && m[pid]?.detached === h.detached ? m : { ...m, [pid]: h })),
        )
        .catch(() => undefined);
    },
    [client],
  );
  const [branchWorking, setBranchWorking] = useState(false);
  /** 作業ブランチを選ぶ画面（開いていなければ undefined） */
  const [branchDialog, setBranchDialog] = useState<{ projectId: string; threadId: string }>();
  const [branchWorkingDlg, setBranchWorkingDlg] = useState(false);
  /** 作業フォルダを選ぶ画面（開いていなければ undefined） */
  const [folderDialog, setFolderDialog] = useState<{ projectId: string; threadId: string }>();
  const [folderWorking, setFolderWorking] = useState(false);
  const loadFolders = useCallback(
    () => (folderDialog && client.listFolders ? client.listFolders(folderDialog.projectId) : Promise.resolve([])),
    [client, folderDialog],
  );
  const loadBranches = useCallback(
    () => (branchDialog && client.listBranches ? client.listBranches(branchDialog.projectId, branchDialog.threadId) : Promise.resolve({ branches: [] })),
    [client, branchDialog],
  );
  /** ペンで書き込む画像（開いていなければ undefined） */
  const [annotating, setAnnotating] = useState<string>();
  /** Claude からのインポートの画面 */
  const [importOpen, setImportOpen] = useState(false);
  /** Claude Code CLI のログイン状態 */
  const [agent, setAgent] = useState<AgentAuthStatus>();
  /** Antigravity のログインの状態・利用上限・モデルの一覧 */
  const [agy, setAgy] = useState<AgentAuthStatus>();
  const [agyUsage, setAgyUsage] = useState<AgyUsageGroup[]>([]);
  const [agyModels, setAgyModels] = useState<AgyModelInfo[]>([]);
  // agy の利用上限は、裏で定期的には取らない（起動したとき・詳細を開いたとき・agy の返答が終わったときだけ）
  const refreshAgyUsage = useCallback(() => {
    void client
      .agyUsage?.()
      .then((g) => g.length > 0 && setAgyUsage(g))
      .catch(() => undefined);
  }, [client]);
  /** ターミナルでログインを始める依頼（番号が変わるたびに新しいターミナルを開く） */
  const [loginRequest, setLoginRequest] = useState<{ key: number; run: 'claude-login' | 'agy-login' }>();

  const threads = (projectId && threadsByProject[projectId]) || NO_THREADS;
  /** 左パネルの並び：アイデア → タスク → 並べ替えた順 → まだ並べ替えていないもの（読み込んだ順） */
  const orderedProjects = useMemo(() => {
    const rank = (id: string) => {
      const i = projectOrder.indexOf(id);
      return i < 0 ? Number.MAX_SAFE_INTEGER : i;
    };
    const list = projects.filter((p) => p.kind === 'project');
    const order = new Map(list.map((p, i) => [p.id, i]));
    list.sort((a, b) => rank(a.id) - rank(b.id) || order.get(a.id)! - order.get(b.id)!);
    return [...projects.filter((p) => p.kind !== 'project'), ...list];
  }, [projects, projectOrder]);
  const orderedThreads = useMemo(
    () => Object.fromEntries(Object.entries(threadsByProject).map(([id, rows]) => [id, sortByOrder(rows, threadOrder[id])])),
    [threadsByProject, threadOrder],
  );
  const project = projects.find((p) => p.id === projectId);
  const inbox = projects.find((p) => p.kind === 'inbox');
  const isTask = project?.kind === 'task';
  const lock = projectId ? locks[projectId] : undefined;
  const writable = lockWritable(lock);

  // 左右の列の幅（仕切りで変えられる。端末に覚えておく）
  const windowWidth = useWindowWidth();
  const [sideWidth, setSideWidth] = usePersistentWidth('iolite.sideWidth', SIDE.default);
  /** 右パネルを開いたときに、左パネルを自動で隠したか（閉じたら戻すため） */
  const autoHidSide = useRef(false);
  /** 左パネル（スレッド一覧）を隠しているか。端末に覚えておく */
  const [sideHidden, setSideHidden] = useState(() => viewStore.getItem('iolite.sideHidden') === '1');
  const toggleSide = useCallback(() => {
    // 自分で切り替えたら、右パネルを閉じたときに自動で戻すのはやめる
    autoHidSide.current = false;
    setSideHidden((h) => {
      viewStore.setItem('iolite.sideHidden', h ? '0' : '1');
      return !h;
    });
  }, []);
  // Ctrl+B（Mac は Cmd+B）で左パネルの表示を切り替える
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        toggleSide();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggleSide]);
  const [panelWidth, setPanelWidth] = usePersistentWidth('iolite.panelWidth', PANEL.default);
  const panelShown = !!project && !!panel;
  const sideMax = Math.min(SIDE.max, windowWidth - CENTER_MIN - (panelShown ? PANEL.min : 0));
  const side = clamp(sideWidth, SIDE.min, sideMax);
  const panelMax = windowWidth - side - CENTER_MIN;
  const panelW = clamp(panelWidth, PANEL.min, panelMax);
  const columns = `${sideHidden ? '' : `${side}px `}minmax(0, 1fr)${panelShown ? ` ${panelW}px` : ''}`;
  // ウィンドウが狭いときに右パネルを開いたら、会話の欄が窮屈にならないよう左パネルを隠す。
  // 自分で隠したのでなければ、右パネルを閉じたときに戻す（端末に覚えた表示の設定は変えない）
  const layoutRef = useRef({ windowWidth, side, panelW, sideHidden });
  useEffect(() => {
    layoutRef.current = { windowWidth, side, panelW, sideHidden };
  });
  const panelOpened = useCallback(() => {
    const l = layoutRef.current;
    if (!l.sideHidden && l.windowWidth - l.side - l.panelW < 640) {
      autoHidSide.current = true;
      setSideHidden(true);
    }
  }, []);
  const panelClosed = useCallback(() => {
    if (!autoHidSide.current) return;
    autoHidSide.current = false;
    setSideHidden(false);
  }, []);
  const thread = threads.find((t) => t.id === threadId);
  const chat = (threadId && chats[threadId]) || initialChat;

  // イベントの受け口から「今開いているスレッド」を見るため
  const threadIdRef = useRef(threadId);
  useEffect(() => {
    threadIdRef.current = threadId;
  }, [threadId]);

  /** プロジェクトのスレッド一覧を書き換える */
  const setThreads = useCallback(
    (update: ThreadRow[] | ((rows: ThreadRow[]) => ThreadRow[]), pid: string | undefined) => {
      if (!pid) return;
      setThreadsByProject((m) => ({ ...m, [pid]: typeof update === 'function' ? update(m[pid] ?? []) : update }));
    },
    [],
  );

  const setExpandedSaved = useCallback((update: (s: ReadonlySet<string>) => ReadonlySet<string>) => {
    setExpanded((s) => {
      const next = update(s);
      viewStore.setItem('iolite.expanded', JSON.stringify([...next]));
      return next;
    });
  }, []);

  const report = useCallback((err: unknown) => setError((err as Error).message ?? String(err)), []);

  // 初期設定：作業フォルダがまだなければウィザードを出し、用意できるまで一覧は読まない
  /** Iolite のフォルダ（サーバーモードなど、使えない環境では undefined） */
  const [ioliteFolder, setIoliteFolder] = useState<{ base: string; projects: string; tasks: string }>();
  const [folderOpen, setFolderOpen] = useState(false);
  /** 新しいタスクの画面（タスクの項目の ID） */
  const [newTaskOpen, setNewTaskOpen] = useState<string>();
  /** プロジェクトを追加する画面 */
  const [addingProject, setAddingProject] = useState(false);
  const [setupOpen, setSetupOpen] = useState<'first' | 'menu'>();
  const [workspaceReady, setWorkspaceReady] = useState(!client.setup);
  /** 作業フォルダを用意し直したら増やす（一覧を読み直す） */
  const [workspaceKey, setWorkspaceKey] = useState(0);
  useEffect(() => {
    if (!client.setup) return;
    void client.setup
      .needed()
      .then((needed) => {
        if (needed) setSetupOpen('first');
        else setWorkspaceReady(true);
      })
      .catch(() => setWorkspaceReady(true));
  }, [client]);

  const workspaceApplied = () => {
    setProjects([]);
    setProjectId(undefined);
    setThreadsByProject({});
    setThreadId(undefined);
    setWorkspaceReady(true);
    setWorkspaceKey((k) => k + 1);
  };

  useEffect(() => {
    if (client.serverMode) return;
    client.ioliteFolder?.state().then(setIoliteFolder, () => undefined);
  }, [client, workspaceKey]);

  // 最初にプロジェクトの一覧を読む
  useEffect(() => {
    if (!workspaceReady) return;
    client
      .listProjects()
      .then((list) => {
        setProjects(list);
        // 起動時は、前回開いていたプロジェクト（なければこの端末にあるもの、それもなければアイデア）を開く
        const last = viewStore.getItem('iolite.lastProject');
        const first = (
          list.find((p) => p.id === last && p.path) ??
          list.find((p) => p.kind === 'project' && p.path) ??
          list.find((p) => p.path)
        )?.id;
        setProjectId((current) => current ?? first);
        if (first) setExpandedSaved((s) => toggleIn(s, first, true));
      })
      .catch(report);
  }, [client, report, workspaceReady, workspaceKey, setExpandedSaved]);

  /** プロジェクトを開く（左パネルでも展開する） */
  const selectProject = (id: string) => {
    setExpandedSaved((s) => toggleIn(s, id, true));
    if (id === projectId) return;
    setThreadId(undefined);
    setDiffCount(undefined);
    setProjectId(id);
  };

  /** スレッドを開く（別のプロジェクトのものなら、そのプロジェクトに切り替える） */
  const selectThread = (pid: string, id: string) => {
    setExpandedSaved((s) => toggleIn(s, pid, true));
    if (pid !== projectId) {
      setDiffCount(undefined);
      setProjectId(pid);
    }
    setThreadId(id);
    setUnreadThreads((s) => toggleIn(s, id, false));
  };

  // 開いているプロジェクトを覚えておく（次に起動したときに開く）
  useEffect(() => {
    if (projectId) viewStore.setItem('iolite.lastProject', projectId);
  }, [projectId]);
  // プロジェクトごとに、最後に開いていたスレッドを覚えておく（次に起動したとき・プロジェクトを切り替えたときに開く）
  useEffect(() => {
    // 切り替えの途中（スレッドがまだ前のプロジェクトのもの）は覚えない
    if (!projectId || !threadId || !threadsByProject[projectId]?.some((t) => t.id === threadId)) return;
    const map = readJson<Record<string, string>>('iolite.lastThread') ?? {};
    if (map[projectId] === threadId) return;
    viewStore.setItem('iolite.lastThread', JSON.stringify({ ...map, [projectId]: threadId }));
  }, [projectId, threadId, threadsByProject]);

  // 展開したプロジェクトのスレッド一覧を読む（開くと、そのプロジェクトの編集の権利も取る）
  const loadingThreads = useRef(new Set<string>());
  useEffect(() => {
    for (const id of expanded) {
      if (id === projectId || threadsByProject[id] || loadingThreads.current.has(id)) continue;
      if (!projects.some((p) => p.id === id && p.path)) continue;
      loadingThreads.current.add(id);
      client
        .listThreads(id)
        .then((rows) => setThreads(rows, id))
        .catch(() => undefined)
        .finally(() => loadingThreads.current.delete(id));
    }
  }, [client, expanded, projects, projectId, threadsByProject, setThreads]);

  /** プロジェクトの並べ替え（ドラッグ） */
  const reorderProjects = (ids: string[]) => {
    setProjectOrder(ids);
    viewStore.setItem('iolite.projectOrder', JSON.stringify(ids));
  };

  /** スレッドの並べ替え（ドラッグ） */
  const moveThread = (pid: string, id: string, target: string, after: boolean) => {
    const ids = (orderedThreads[pid] ?? []).map((t) => t.id);
    const next = { ...threadOrder, [pid]: moveInOrder(ids, id, target, after) };
    setThreadOrder(next);
    viewStore.setItem('iolite.threadOrder', JSON.stringify(next));
  };

  // ログイン状態は、起動したときと、ウィンドウに戻ってきたとき（ログインを済ませたあとなど）に読み直す
  useEffect(() => {
    if (!client.agentStatus) return;
    const load = () => {
      if (client.agentStatuses) {
        void client
          .agentStatuses()
          .then((s) => {
            setAgent(s.claude);
            setAgy(s.antigravity);
            if (s.antigravity.loggedIn) {
              void client.agyModels?.().then((m) => m.length > 0 && setAgyModels(m)).catch(() => undefined);
              refreshAgyUsage();
            }
          })
          .catch(() => undefined);
        return;
      }
      void client.agentStatus?.().then(setAgent).catch(() => undefined);
    };
    load();
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, [client, refreshAgyUsage]);

  // リンクなどをブラウザペインで開いたら、右のパネルのブラウザのタブを出す（Claude が使うだけでは開かない）
  useEffect(
    () =>
      client.preview?.onShow(() => {
        panelOpened();
        setPanel('browser');
      }),
    [client, panelOpened],
  );

  // アプリの更新の状態
  useEffect(() => {
    const api = client.updates;
    if (!api) return;
    void api.state().then(setUpdate).catch(() => undefined);
    return api.onChange(setUpdate);
  }, [client]);

  const checkUpdate = () => {
    setShowLatest(true);
    void client.updates?.check().finally(() => setTimeout(() => setShowLatest(false), 8000));
  };

  /** 決まりと、エージェントからの提案（開いているプロジェクトのもの） */
  const [rulesTick, setRulesTick] = useState(0);
  const [rules, setRules] = useState<{ projectId: string; view: RulesView }>();
  const [rulesOpen, setRulesOpen] = useState(false);
  const [ruleWorking, setRuleWorking] = useState(false);
  useEffect(() => {
    if (!projectId || !client.rules) return;
    let live = true;
    void client.rules
      .get(projectId)
      .then((view) => live && setRules({ projectId, view }))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [client, projectId, rulesTick]);
  const answerRule = (id: string, accept: boolean) => {
    if (!projectId) return;
    setRuleWorking(true);
    client.rules
      ?.answer(projectId, id, accept)
      .catch(report)
      .finally(() => setRuleWorking(false));
  };

  /** 読み込み済みの会話（イベントの中から、いまのものを見る） */
  const chatsRef = useRef(chats);
  useEffect(() => {
    chatsRef.current = chats;
  }, [chats]);

  // ロックと同期のイベント
  useEffect(
    () =>
      client.onProjectEvent(({ projectId: id, event }) => {
        if (event.type === 'lock') {
          setLocks((m) => ({ ...m, [id]: event.lock }));
          // 同期が終わったら（ほかの端末の進みを取り込んだかもしれないので）一覧を読み直す
          if (event.lock.state !== 'checking') {
            client
              .listThreads(id)
              .then((rows) => setThreadsByProject((m) => (m[id] ? { ...m, [id]: rows } : m)))
              .catch(() => undefined);
          }
        }
        else if (event.type === 'remote_updated') {
          // ほかの端末で進んだ：一覧と、読み込み済みの会話を読み直す
          setRulesTick((n) => n + 1);
          void client
            .listThreads(id)
            .then(async (rows) => {
              setThreadsByProject((m) => (m[id] ? { ...m, [id]: rows } : m));
              for (const row of rows) {
                if (!chatsRef.current[row.id]?.historyLoaded) continue;
                const entries = await client.loadHistory(id, row.id);
                dispatch({
                  threadId: row.id,
                  action: { type: 'history_refreshed', entries, ...(row.plan ? { plan: row.plan } : {}) },
                });
              }
            })
            .catch(() => undefined);
        }
        else if (event.type === 'rules_changed') setRulesTick((n) => n + 1);
        else if (event.type === 'threads_changed') {
          client
            .listThreads(id)
            .then((rows) => setThreadsByProject((m) => (m[id] ? { ...m, [id]: rows } : m)))
            .catch(() => undefined);
        } else if (event.type === 'projects_changed') client.listProjects().then(setProjects).catch(() => undefined);
        else {
          setSyncs((m) => ({ ...m, [id]: event }));
          // 送り始めたらいったん消す（送っている間に変わった分は、また付く）。失敗したら残っている
          if (event.state !== 'saved') setUnsynced((m) => ({ ...m, [id]: event.state === 'error' }));
        }
      }),
    [client],
  );

  // サーバーモード：接続の状態と、つなぎ直したときの読み直し
  const [server, setServer] = useState<ServerState>();
  const [serverOpen, setServerOpen] = useState(false);
  const [cloneOpen, setCloneOpen] = useState<{ url?: string }>();
  const threadsByProjectRef = useRef(threadsByProject);
  useEffect(() => {
    threadsByProjectRef.current = threadsByProject;
  }, [threadsByProject]);
  useEffect(() => {
    const api = client.server;
    if (!api) return;
    void api.state().then(setServer).catch(() => undefined);
    const offChange = api.onChange(setServer);
    const offReset = api.onReset(() => {
      // 返答中のスレッドは、このあとサーバーから届く
      setBusyThreads(new Set());
      setWorkspaceKey((k) => k + 1);
      setRulesTick((n) => n + 1);
      for (const [id, rows] of Object.entries(threadsByProjectRef.current)) {
        client.listThreads(id).then((next) => setThreadsByProject((m) => ({ ...m, [id]: next }))).catch(() => undefined);
        client.lockStatus(id).then((l) => setLocks((m) => ({ ...m, [id]: l }))).catch(() => undefined);
        for (const row of rows) {
          if (chatsRef.current[row.id]?.historyLoaded) void client.openThread?.(id, row.id).catch(() => undefined);
        }
      }
    });
    return () => {
      offChange();
      offReset();
    };
  }, [client]);

  // プロジェクトを選んだらロックの状態とスレッドの一覧を読む
  useEffect(() => {
    if (!projectId) return;
    client
      .lockStatus(projectId)
      .then((l) => setLocks((m) => ({ ...m, [projectId]: l })))
      .catch(report);
    client
      .listThreads(projectId)
      .then((rows) => {
        setThreads(rows, projectId);
        // 選んでいるスレッドがこのプロジェクトにあればそのまま（アイデアから移した直後など）。
        // なければ、このプロジェクトで最後に開いていたスレッド、それもなければアーカイブしていない最初のスレッド
        const remembered = readJson<Record<string, string>>('iolite.lastThread')?.[projectId];
        const open = rows.filter((r) => r.status !== 'closed');
        setThreadId((current) =>
          current && rows.some((r) => r.id === current)
            ? current
            : (open.find((r) => r.id === remembered) ?? open[0])?.id,
        );
      })
      .catch(report);
  }, [client, projectId, report, setThreads]);

  // エンジンからのイベント
  useEffect(
    () =>
      client.onEvent(({ projectId: pid, threadId: id, event }) => {
        dispatch({ threadId: id, action: { type: 'event', event } });
        if (SAVED_EVENTS.has(event.type)) setUnsynced((m) => (m[pid] ? m : { ...m, [pid]: true }));
        if (event.type === 'busy') {
          setBusyThreads((s) => toggleIn(s, id, event.busy));
          if (event.busy) {
            setErroredThreads((s) => toggleIn(s, id, false));
          } else {
            // 返答が終わった：開いていないスレッドは未読に。ファイルが変わったかもしれないので差分を読み直す
            if (id !== threadIdRef.current) setUnreadThreads((s) => toggleIn(s, id, true));
            setDiffRefresh((n) => n + 1);
            refreshUsage();
            refreshAgyUsage();
          }
        } else if (event.type === 'resync') {
          setBusyThreads((s) => toggleIn(s, id, !!event.live));
        } else if (event.type === 'error' || event.type === 'exited') {
          setErroredThreads((s) => toggleIn(s, id, true));
        } else if (event.type === 'run_settings') {
          setThreads((rows) => rows.map((r) => (r.id === id ? { ...r, run: event.run } : r)), pid);
        } else if (event.type === 'thread_updated') {
          setThreads((rows) => rows.map((r) => (r.id === event.thread.id ? event.thread : r)), pid);
        } else if (event.type === 'rate_limit') {
          setRateLimits(event.windows);
        }
      }),
    [client, setThreads, refreshUsage, refreshAgyUsage],
  );

  // プロジェクトのフォルダのブランチを読む（切り替えたとき・返答が終わったとき）
  useEffect(() => {
    if (!projectId || !client.currentBranch) return;
    void client
      .currentBranch(projectId)
      .then((h) =>
        setRootHead((m) => (m[projectId]?.name === h.name && m[projectId]?.detached === h.detached ? m : { ...m, [projectId]: h })),
      )
      .catch(() => undefined);
  }, [client, projectId, diffRefresh]);

  // スレッドを開いたら履歴を読む（一度だけ）
  useEffect(() => {
    if (!projectId || !threadId || chats[threadId]?.historyLoaded) return;
    void (async () => {
      // サーバーモードでは、途中経過も含めた全体がイベントで届く
      if (await client.openThread?.(projectId, threadId)) return undefined;
      return client.loadHistory(projectId, threadId);
    })()
      .then((entries) => {
        if (!entries) return;
        dispatch({ threadId, action: { type: 'history', entries } });
        // 保存されているやることリストを、履歴の終わりにカードで出す
        const plan = threadsByProject[projectId]?.find((t) => t.id === threadId)?.plan;
        if (plan) dispatch({ threadId, action: { type: 'plan_loaded', plan } });
      })
      .catch(report);
    // chats は読み込み済みかどうかを見るだけなので、変わるたびに読み直さない
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, projectId, threadId, report]);

  const addProject = (missing?: ProjectListing) => {
    if (client.serverMode) return setCloneOpen({ url: missing?.repoUrl });
    // 見つからないプロジェクトの選び直しは、選んだ場所をそのまま使う
    if (missing || !client.createProject || !client.addProjectAt) {
      client.addProject().then((p) => p && projectAdded(p)).catch(report);
      return;
    }
    setAddingProject(true);
  };

  const projectAdded = (p: ProjectListing) => {
    setProjects((list) => (list.some((x) => x.id === p.id) ? list.map((x) => (x.id === p.id ? p : x)) : [...list, p]));
    selectProject(p.id);
  };

  /** 新しいスレッド（pid を省くと開いているプロジェクト） */
  const newThread = (pid?: string) => {
    const target = pid ?? projectId;
    if (!target) return;
    // タスクは、名前とフォルダを決めてから始める
    if (client.createTask && projects.find((p) => p.id === target)?.kind === 'task') return setNewTaskOpen(target);
    client
      .createThread(target)
      .then((row) => threadCreated(row, target))
      .catch(report);
  };

  const threadCreated = (row: ThreadRow, target: string) => {
    setThreads((rows) => [row, ...rows], target);
    setExpandedSaved((s) => toggleIn(s, target, true));
    if (target !== projectId) {
      setDiffCount(undefined);
      setProjectId(target);
    }
    setThreadId(row.id);
    dispatch({ threadId: row.id, action: { type: 'history', entries: [] } });
  };

  const send = (text: string) => {
    if (!projectId || !threadId) return;
    // 返答の途中は追記として送る（エンジンが待ちに入れ、取り込まれたら会話に出す）
    if (chats[threadId]?.busy) {
      client.send(projectId, threadId, text, []).catch(report);
      return;
    }
    const files = attached[threadId] ?? [];
    setAttached((a) => ({ ...a, [threadId]: [] }));
    dispatch({
      threadId,
      action: {
        type: 'local_user',
        text,
        attachments: files.map((f) => ({ name: f.name, kind: f.kind, preview: f.preview })),
      },
    });
    client
      .send(
        projectId,
        threadId,
        text,
        files.map((f) => f.id),
      )
      .catch(report);
  };

  /** 添付を足す（ファイルを渡さなければ、ファイルを選ぶ画面を開く） */
  const attach = async (files?: File[]) => {
    const api = client.attachments;
    if (!api || !threadId) return;
    const id = threadId;
    try {
      const added = files ? await api.fromFiles(files) : await api.pick();
      if (added.length) setAttached((a) => ({ ...a, [id]: [...(a[id] ?? []), ...added] }));
    } catch (err) {
      report(err);
    }
  };

  /** チャットのリンクの操作（開く・表示・コピー・添付）。スレッドの作業フォルダを基準にする */
  const linkActions: LinkActions | undefined = client.links
    ? {
        resolve: (href) => client.links!.resolve(projectId ?? '', threadId, href),
        open: (href, how) => client.links!.open(projectId ?? '', threadId, href, how),
        reveal: (href) => client.links!.reveal(projectId ?? '', threadId, href),
        copy: (text) => client.links!.copy(text),
        attach: client.attachments
          ? async (path) => {
              if (!threadId) return;
              const id = threadId;
              const added = await client.attachments!.fromPath(path);
              setAttached((a) => ({ ...a, [id]: [...(a[id] ?? []), added] }));
            }
          : undefined,
        onError: report,
        mac: client.platform === 'darwin',
      }
    : undefined;

  const removeAttachment = (attachmentId: string) => {
    if (!threadId) return;
    const id = threadId;
    setAttached((a) => ({ ...a, [id]: (a[id] ?? []).filter((f) => f.id !== attachmentId) }));
    void client.attachments?.discard(attachmentId).catch(() => undefined);
  };

  const answerPermission = useCallback(
    (requestId: string, behavior: 'allow' | 'deny', extra?: { mode?: PermissionMode; message?: string; answers?: Record<string, string> }) => {
      if (!threadId) return;
      dispatch({ threadId, action: { type: 'permission_resolved', requestId, behavior, answers: extra?.answers } });
      const decision: PermissionDecision =
        behavior === 'allow'
          ? { behavior, ...(extra?.mode ? { mode: extra.mode } : {}), ...(extra?.answers ? { answers: extra.answers } : {}) }
          : { behavior, message: extra?.message ?? '作者が拒否しました' };
      client.respondPermission(threadId, requestId, decision).catch(report);
    },
    [client, threadId, report],
  );

  /** プロジェクトのフォルダを、開いているスレッドの作業ブランチに切り替える */
  const switchToWorkBranch = async () => {
    if (!projectId || !thread?.workBranch || !client.switchBranch) return;
    const pid = projectId;
    setBranchWorking(true);
    try {
      await client.switchBranch(pid, thread.workBranch);
      refreshRootHead(pid);
      setDiffRefresh((n) => n + 1);
    } catch (err) {
      report(err);
    } finally {
      setBranchWorking(false);
    }
  };

  const renameThread = async (pid: string, id: string, title: string) => {
    // 先に画面へ反映し、エンジンの答えで確定する
    setThreads((rows) => rows.map((r) => (r.id === id ? { ...r, title } : r)), pid);
    try {
      const row = await client.renameThread(pid, id, title);
      setThreads((rows) => rows.map((r) => (r.id === id ? row : r)), pid);
    } catch (err) {
      report(err);
      setThreads(await client.listThreads(pid), pid);
    }
  };

  /** スレッドをアーカイブする・戻す（アーカイブした開いているスレッドは閉じる） */
  const archiveThread = async (pid: string, id: string, archived: boolean) => {
    try {
      const row = await client.archiveThread!(pid, id, archived);
      setThreads((rows) => (rows.some((r) => r.id === id) ? rows.map((r) => (r.id === id ? row : r)) : [row, ...rows]), pid);
      if (archived && threadId === id) setThreadId(undefined);
    } catch (err) {
      report(err);
      throw err;
    }
  };
  const [archiveOpen, setArchiveOpen] = useState(false);
  /** CLI から取ったモデルの一覧（Opus 5.5 などのバージョン付き）。起動したときとウィンドウに戻ったときに読み直す */
  const [models, setModels] = useState<ClaudeModelInfo[]>([]);
  const loadModels = useCallback(() => {
    void client
      .agentModels?.()
      .then((m) => m.length > 0 && setModels(m))
      .catch(() => undefined);
  }, [client]);
  useEffect(() => {
    loadModels();
    window.addEventListener('focus', loadModels);
    return () => window.removeEventListener('focus', loadModels);
  }, [loadModels]);
  /** Claude Code CLI の新しい版。起動したときと1日ごとに裏で確かめる（更新は押したときだけ） */
  const [cli, setCli] = useState<CliVersionInfo>();
  const [cliUpdating, setCliUpdating] = useState(false);
  useEffect(() => {
    const check = () => void client.cli?.check().then(setCli).catch(() => undefined);
    check();
    const t = setInterval(check, 24 * 60 * 60_000);
    return () => clearInterval(t);
  }, [client]);
  const updateCli = () => {
    setCliUpdating(true);
    client.cli
      ?.update()
      .then((v) => {
        setCli(v);
        loadModels();
      })
      .catch(report)
      .finally(() => setCliUpdating(false));
  };
  /** 画面のテーマ（端末に覚えておく。ダーク・ライトはエンジンの外の Electron が切り替え、ブラックは色を差し替える） */
  const [theme, setTheme] = useState<ThemeName>('system');
  useEffect(() => {
    void client.theme?.get().then(setTheme).catch(() => undefined);
  }, [client]);
  useEffect(() => {
    document.documentElement.dataset['theme'] = theme;
  }, [theme]);
  const changeTheme = (next: ThemeName) => {
    setTheme(next);
    void client.theme?.set(next).catch(report);
  };
  /** 閉じるボタンを押したときの動き（端末に覚えておく） */
  const [closeAction, setCloseAction] = useState<CloseAction>('quit');
  useEffect(() => {
    void client.closeAction?.get().then(setCloseAction).catch(() => undefined);
  }, [client]);
  const changeCloseAction = (next: CloseAction) => {
    void client.closeAction?.set(next).then(() => setCloseAction(next)).catch(report);
  };
  /** 左パネルのスレッドを名前だけで出す（端末に覚えておく） */
  const [compactThreads, setCompactThreads] = useState(() => viewStore.getItem('iolite.compactThreads') === '1');
  /** 親スレッドを選ぶ画面（開いていなければ undefined） */
  const [parentDialog, setParentDialog] = useState<{ projectId: string; threadId: string }>();
  const [parentWorking, setParentWorking] = useState(false);
  const loadArchived = useCallback(() => (client.listArchived ? client.listArchived() : Promise.resolve([])), [client]);

  const deleteThread = async (pid: string, id: string) => {
    const target = (threadsByProject[pid] ?? []).find((t) => t.id === id);
    const ok = await confirm({
      title: 'スレッドを削除しますか？',
      body: target?.branch
        ? '会話・要約・ログを削除します。作業場所（ブランチと worktree）は残ります。'
        : projects.find((p) => p.id === pid)?.kind === 'task'
          ? '会話・要約・ログを削除します。この端末にしかないため、元に戻せません。作業フォルダとファイルは残ります。'
          : '会話・要約・ログを削除します。',
      targets: [{ label: 'スレッド', value: target?.title ?? id }],
      confirmLabel: '削除',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await client.deleteThread(pid, id);
      setThreads((rows) => rows.filter((r) => r.id !== id), pid);
      if (threadId === id) setThreadId(undefined);
    } catch (err) {
      report(err);
    }
  };

  /** 権限のモード・モデル・思考の量を変える。「すべて許可」は確かめてから */
  const changeRun = async (patch: Partial<RunSettings>) => {
    if (!projectId || !threadId) return;
    if (patch.permissionMode === 'bypassPermissions') {
      const ok = await confirm({
        title: 'すべて許可にしますか？',
        body: 'このスレッドでは、ファイルの編集・削除やコマンドの実行を確認なしで行います。外部への送信や取り消せない操作も止まりません。',
        confirmLabel: 'すべて許可にする',
        tone: 'danger',
        icon: ShieldOff,
      });
      if (!ok) return;
    }
    const id = threadId;
    // 先に画面へ反映し、エンジンの答えで確定する
    setThreads((rows) => rows.map((r) => (r.id === id ? { ...r, run: { ...r.run, ...patch } } : r)), projectId);
    try {
      const run = await client.setRunSettings(projectId, id, patch);
      setThreads((rows) => rows.map((r) => (r.id === id ? { ...r, run } : r)), projectId);
    } catch (err) {
      report(err);
      setThreads(await client.listThreads(projectId), projectId);
    }
  };

  /** ロックの更新・引き継ぎ。終わったらスレッドの一覧も読み直す（ほかの端末の進みを反映） */
  const lockAction = async (kind: 'refresh' | 'takeOver') => {
    if (!projectId) return;
    if (kind === 'takeOver' && lock?.state === 'other') {
      const ok = await confirm({
        title: '編集を引き継ぎますか？',
        body: `${lock.lock.deviceName} の最終操作は${relativeTime(lock.lock.heartbeatAt)}です。引き継ぐと ${lock.lock.deviceName} は閲覧のみになり、未保存の変更は反映されません。`,
        targets: [{ label: '端末', value: lock.lock.deviceName }],
        confirmLabel: '編集を引き継ぐ',
        tone: 'warn',
      });
      if (!ok) return;
    }
    setLockWorking(true);
    (kind === 'refresh' ? client.refreshLock(projectId) : client.takeOver(projectId))
      .then(async (l) => {
        setLocks((m) => ({ ...m, [projectId]: l }));
        setThreads(await client.listThreads(projectId), projectId);
      })
      .catch(report)
      .finally(() => setLockWorking(false));
  };

  /** 「ブランチを分ける」（アイデア・タスクでは「プロジェクトに変更」）。スレッドの「…」のメニューから */
  const startImplementation = async (pid: string, tid: string) => {
    const target = projects.find((p) => p.id === pid);
    if (!target) return;
    // 対象のスレッドを開いてから始める（進み具合と結果をその場で見られるように）
    selectThread(pid, tid);
    if (target.kind !== 'project') {
      // タスクは、いまのフォルダの様子を見てから開く（使えないフォルダなら、新しいフォルダを勧める）
      setTaskFolder(target.kind === 'task' ? await client.taskFolder?.(tid).catch(() => undefined) : undefined);
      setNewProjectOpen(true);
      return;
    }
    const root = target.path ?? '';
    const sep = root.includes('\\') ? '\\' : '/';
    const repoName = root.split(/[\\/]/).pop() ?? '';
    const ok = await confirm({
      title: 'ブランチを分けますか？',
      body: 'このスレッド専用の作業場所（ブランチと worktree）を作り、以降はそこで作業します。プロジェクトのフォルダには影響しません。',
      targets: [
        { label: 'ブランチ', value: `iolite/${tid}` },
        { label: '場所', value: `${parentOf(root)}${sep}${repoName}.worktrees${sep}${tid}` },
      ],
      confirmLabel: 'ブランチを分ける',
      icon: GitBranch,
    });
    if (!ok) return;
    client
      .startImplementation(pid, tid)
      .then((row) => {
        setThreads((rows) => rows.map((r) => (r.id === row.id ? row : r)), pid);
        setDiffRefresh((n) => n + 1);
      })
      .catch(report);
  };

  /** タスクの作業フォルダを、フォルダを選ぶ画面で選ぶ（git リポジトリでなくてもよい） */
  const pickTaskFolder = async (pid: string, tid: string) => {
    try {
      const picked = await client.pickProjectFolder?.('task');
      if (!picked) return;
      const row = await client.setThreadFolder!(pid, tid, picked.path);
      setThreads((rows) => rows.map((r) => (r.id === tid ? row : r)), pid);
      setDiffRefresh((n) => n + 1);
    } catch (err) {
      report(err);
    }
  };

  /** アイデア・タスクのスレッドをプロジェクトにする（できなければ、理由はダイアログに出す） */
  const createProject = async (options: NewProjectOptions) => {
    if (!threadId) return;
    const movedThreadId = threadId;
    const from = projectId;
    const { project: created } = await client.createProjectFromInbox(movedThreadId, options);
    setNewProjectOpen(false);
    setProjects(await client.listProjects().catch(() => [...projects, created]));
    // 移した先のプロジェクトに切り替えて、スレッドを開く（一覧は切り替えのときに読み直す）
    setThreads((rows) => rows.filter((r) => r.id !== movedThreadId), from);
    setThreadId(movedThreadId);
    setExpandedSaved((x) => toggleIn(x, created.id, true));
    setProjectId(created.id);
  };

  /** Claude Code CLI のログインを、アプリ内のターミナルで始める */
  const login = () => {
    if (!project || !client.terminal) return;
    setTerminalOpened(true);
    if (!panel) panelOpened();
    setPanel('terminal');
    setLoginRequest((r) => ({ key: (r?.key ?? 0) + 1, run: 'claude-login' }));
  };
  /** Antigravity CLI のログインを、アプリ内のターミナルで始める */
  const agyLogin = () => {
    if (!project || !client.terminal) return;
    setTerminalOpened(true);
    if (!panel) panelOpened();
    setPanel('terminal');
    setLoginRequest((r) => ({ key: (r?.key ?? 0) + 1, run: 'agy-login' }));
  };

  /** スレッドのエージェントを切り替える（会話があれば、引き継いだ新しいスレッドができるので、そちらを開く） */
  const switchAgent = async (pid: string, tid: string, next: AgentKind) => {
    try {
      const row = await client.switchAgent!(pid, tid, next);
      setThreads((rows) => (rows.some((r) => r.id === row.id) ? rows.map((r) => (r.id === row.id ? row : r)) : [row, ...rows]), pid);
      if (row.id !== tid) {
        dispatch({ threadId: row.id, action: { type: 'history', entries: [] } });
        selectThread(pid, row.id);
      }
    } catch (err) {
      report(err);
    }
  };

  const openPanel = (tab: PanelTab) => {
    if (tab === 'terminal') setTerminalOpened(true);
    if (panel === tab) panelClosed();
    else if (!panel) panelOpened();
    setPanel((current) => (current === tab ? undefined : tab));
  };

  /** 取り下げた追記を入力欄に戻す（書きかけがあれば、その前に置く） */
  const restoreDraft = (tid: string, texts: string[]) =>
    setDrafts((d) => ({ ...d, [tid]: [...texts, d[tid] ?? ''].filter((t) => t.trim()).join('\n\n') }));
  const setDraft = (text: string) => {
    if (threadId) setDrafts((d) => ({ ...d, [threadId]: text }));
  };

  /** ターミナルで選んだ文字を、コードブロックとして入力欄に足す */
  const pasteToChat = (text: string) => {
    if (!threadId) return;
    const block = `\`\`\`\n${text.replace(/\s+$/, '')}\n\`\`\`\n`;
    setDrafts((d) => {
      const current = d[threadId] ?? '';
      return { ...d, [threadId]: current ? `${current.replace(/\s*$/, '')}\n\n${block}` : block };
    });
  };

  const pendingByThread = useMemo(
    () => Object.fromEntries(Object.entries(chats).map(([id, c]) => [id, pendingPermissions(c)])),
    [chats],
  );

  /** 質問への答えだけを待っているスレッド */
  const askingThreads = useMemo(
    () => new Set(Object.entries(chats).flatMap(([id, c]) => (onlyQuestions(c) ? [id] : []))),
    [chats],
  );

  /** 返答は終わったが、裏の作業（サブエージェントなど）が続いているスレッド */
  const backgroundThreads = useMemo(
    () =>
      new Map(
        Object.entries(chats).flatMap(([id, c]) =>
          c.background?.length ? [[id, c.background.some((t) => t.kind === 'agent') ? 'agent' : 'command'] as const] : [],
        ),
      ),
    [chats],
  );

  /** 差分・ブラウザ・ターミナルのボタン（スレッドを開いていれば見出しの右、なければ上の帯に置く） */
  const subagents = (threadId ? chats[threadId]?.subagents : undefined) ?? [];
  const panelButtons = (
    <div className="group">
      {subagents.length > 0 && (
        <button
          type="button"
          className={`icon-btn${panel === 'subagents' ? ' on' : ''}`}
          onClick={() => openPanel('subagents')}
          title="サブエージェント"
          aria-label="サブエージェント"
          aria-pressed={panel === 'subagents'}
        >
          <Bot />
        </button>
      )}
      <button
        type="button"
        className={`icon-btn${panel === 'diff' ? ' on' : ''}`}
        onClick={() => openPanel('diff')}
        title="差分"
        aria-label="差分"
        aria-pressed={panel === 'diff'}
      >
        <FileDiff />
        {!!diffCount && <span className="count">{diffCount}</span>}
      </button>
      {client.preview && (
        <button
          type="button"
          className={`icon-btn${panel === 'browser' ? ' on' : ''}`}
          onClick={() => openPanel('browser')}
          title="ブラウザ"
          aria-label="ブラウザ"
          aria-pressed={panel === 'browser'}
        >
          <Globe />
        </button>
      )}
      {client.terminal && (
        <button
          type="button"
          className={`icon-btn${panel === 'terminal' ? ' on' : ''}`}
          onClick={() => openPanel('terminal')}
          title="ターミナル"
          aria-label="ターミナル"
          aria-pressed={panel === 'terminal'}
        >
          <SquareTerminal />
        </button>
      )}
    </div>
  );

  const header: ChatHeaderProps | undefined = thread && {
    title: thread.title,
    ...(project ? { tools: panelButtons } : {}),
  };

  return (
    <div className="app">
      <header className={`top${client.platform === 'darwin' ? ' mac' : ''}`}>
        {/* アプリ名は出さず、ロゴだけ（名前はマウスを載せると出る。開発版はロゴが橙） */}
        <span className="brand" title={appInfo?.name ?? 'Iolite'} aria-label={appInfo?.name ?? 'Iolite'}>
          <span className={`logo${appInfo?.dev ? ' dev' : ''}`} aria-hidden="true" />
        </span>
        <AppMenu
          onCommand={client.appCommand}
          onAddProject={() => addProject()}
          onFolder={client.ioliteFolder && !client.serverMode ? () => setFolderOpen(true) : undefined}
          onServer={client.server && server ? () => setServerOpen(true) : undefined}
          onNewThread={() => newThread()}
          canNewThread={!!projectId && writable}
          onLogin={client.terminal && project ? login : undefined}
          accounts={[
            agent?.loggedIn
              ? { label: `Claude Code：ログイン済み${agent.email ? `（${agent.email}）` : ''}` }
              : { label: 'Claude Code にログイン', onSelect: client.terminal && project ? login : undefined },
            ...(agy?.installed
              ? [
                  agy.loggedIn
                    ? { label: `Antigravity：ログイン済み${agy.plan ? `（${agy.plan}）` : ''}` }
                    : { label: 'Antigravity にログイン', onSelect: client.terminal && project ? agyLogin : undefined },
                ]
              : []),
          ]}
          onImport={client.claudeImport ? () => setImportOpen(true) : undefined}
          onCheckUpdate={client.updates ? checkUpdate : undefined}
          onSetup={client.setup ? () => setSetupOpen('menu') : undefined}
          onArchive={client.listArchived ? () => setArchiveOpen(true) : undefined}
          onRules={client.rules && rules && rules.projectId === projectId ? () => setRulesOpen(true) : undefined}
          theme={client.theme ? theme : undefined}
          onTheme={client.theme ? changeTheme : undefined}
          closeAction={closeAction}
          onCloseAction={client.closeAction ? changeCloseAction : undefined}
          compactThreads={compactThreads}
          onToggleCompactThreads={() =>
            setCompactThreads((v) => {
              viewStore.setItem('iolite.compactThreads', v ? '0' : '1');
              return !v;
            })
          }
          runtimeLabel={appInfo ? `${appInfo.name} ${appInfo.version} / ${client.runtimeLabel}` : client.runtimeLabel}
          mac={client.platform === 'darwin'}
        />
        <button
          type="button"
          className="icon-btn"
          onClick={toggleSide}
          title={`${sideHidden ? '左パネルを表示' : '左パネルを隠す'}（${client.platform === 'darwin' ? 'Cmd' : 'Ctrl'}+B）`}
          aria-label={sideHidden ? '左パネルを表示' : '左パネルを隠す'}
          aria-pressed={!sideHidden}
        >
          {sideHidden ? <PanelLeftOpen /> : <PanelLeftClose />}
        </button>
        <span className="spacer" />
        {project && !thread && panelButtons}
      </header>

      <div className="body" style={{ gridTemplateColumns: columns }}>
        {!sideHidden && (
          <Splitter
            edge="left"
            width={side}
            min={SIDE.min}
            max={sideMax}
            defaultWidth={SIDE.default}
            onChange={setSideWidth}
            offset={side}
            label="スレッド一覧の幅"
          />
        )}
        {panelShown && (
          <Splitter
            edge="right"
            width={panelW}
            min={PANEL.min}
            max={panelMax}
            defaultWidth={PANEL.default}
            onChange={setPanelWidth}
            offset={panelW}
            label="右パネルの幅"
          />
        )}
        {!sideHidden && (
          <Sidebar
            compact={compactThreads}
            projects={orderedProjects}
            projectId={projectId}
            threadsByProject={orderedThreads}
            expanded={expanded}
            threadId={threadId}
            busyThreads={busyThreads}
            pendingByThread={pendingByThread}
            askingThreads={askingThreads}
            backgroundThreads={backgroundThreads}
            unreadThreads={unreadThreads}
            erroredThreads={erroredThreads}
            canEdit={(id) => lockWritable(locks[id])}
            onToggleProject={(id) => setExpandedSaved((s) => toggleIn(s, id, !s.has(id)))}
            onAddProject={addProject}
            serverMode={client.serverMode}
            onSelectThread={selectThread}
            onNewThread={(pid) => newThread(pid)}
            onRenameThread={(pid, id, title) => void renameThread(pid, id, title)}
            onDeleteThread={(pid, id) => void deleteThread(pid, id)}
            onSplitThread={(pid, id) => void startImplementation(pid, id)}
            onSetParent={client.setThreadParent ? (pid, id) => setParentDialog({ projectId: pid, threadId: id }) : undefined}
            onArchiveThread={client.archiveThread ? (pid, id) => void archiveThread(pid, id, true).catch(() => undefined) : undefined}
            onReorder={reorderProjects}
            onMoveThread={moveThread}
            footer={
              <SideFooter
                lock={lock}
                local={isTask}
                sync={projectId ? syncs[projectId] : undefined}
                unsynced={projectId ? unsynced[projectId] : undefined}
                rateLimits={rateLimits}
                onOpenLimits={refreshUsage}
                onSaveNow={projectId && writable && !isTask ? () => void client.saveNow(projectId).catch(report) : undefined}
                agent={agent}
                agy={agy}
                agyUsage={agyUsage}
                onOpenAgyLimits={refreshAgyUsage}
                onAgyLogin={client.terminal && project ? agyLogin : undefined}
                onLogin={client.terminal && project ? login : undefined}
                update={update}
                showLatest={showLatest}
                onInstallUpdate={() => client.updates?.install()}
                cli={cli}
                cliUpdating={cliUpdating}
                onUpdateCli={updateCli}
              />
            }
          />
        )}

        <main className="center">
          <ConnectionBanner state={server} onSettings={() => setServerOpen(true)} />
          {project && (
            <LockBanner
              lock={lock}
              working={lockWorking}
              onRefresh={() => void lockAction('refresh')}
              onTakeOver={() => void lockAction('takeOver')}
            />
          )}
          {project && writable && rules?.projectId === projectId && (
            <RuleProposalBanner
              proposals={rules?.view.proposals ?? []}
              projectName={project.name}
              working={ruleWorking}
              onAnswer={answerRule}
            />
          )}
          {!project ? (
            <div className="placeholder">
              <FolderOpen />
              <p>プロジェクトなし</p>
              <button type="button" className="btn primary" onClick={() => addProject()}>
                {client.serverMode ? 'プロジェクトを追加' : 'フォルダを追加'}
              </button>
            </div>
          ) : !threadId || !header ? (
            <div className="placeholder">
              <p>スレッドなし</p>
              {writable && (
                <button type="button" className="btn primary" onClick={() => newThread()}>
                  新しいスレッド
                </button>
              )}
            </div>
          ) : (
            <LinkActionsContext.Provider value={linkActions}>
             <VisualFrameContext.Provider value={client.visualFrameUrl}>
             {/* ブランチを分けたスレッドは別の場所で動く（画面では場所が分からないので渡さない） */}
             <CwdContext.Provider value={thread?.branch ? undefined : (thread?.folder?.path ?? (project?.kind === 'project' ? project.path : undefined))}>
              <Chat
                key={threadId}
                threadId={threadId}
                header={header}
                chat={chat}
                draft={drafts[threadId] ?? ''}
                onDraftChange={setDraft}
                attachments={attached[threadId] ?? []}
                onAttach={client.attachments ? (files) => void attach(files) : undefined}
                onRemoveAttachment={removeAttachment}
                readOnly={
                  writable
                    ? undefined
                    : lock?.state === 'other'
                      ? `閲覧のみ（${lock.lock.deviceName} で編集中）`
                      : '閲覧のみ'
                }
                branchControl={
                !thread || project?.kind === 'inbox' || (isTask && !thread.folder?.isRepo)
                  ? undefined
                  : isTask
                    ? {
                        label: thread.workBranch ?? 'ブランチなし',
                        title: '作業フォルダのブランチ。押すと切り替え',
                        onClick: client.setWorkBranch ? () => projectId && setBranchDialog({ projectId, threadId: thread.id }) : undefined,
                      }
                  : thread.branch
                    ? { label: thread.branch, title: 'このスレッド専用のブランチ（worktree）で作業しています' }
                    : thread.folder
                      ? {
                          label: thread.folder.head.name ?? thread.workBranch ?? 'ブランチなし',
                          title: `作業フォルダ ${thread.folder.name} のブランチ`,
                        }
                      : {
                        label: thread.workBranch ?? rootBranchOf(projectId) ?? 'ブランチなし',
                        title:
                          rootBranchOf(projectId) && thread.workBranch && rootBranchOf(projectId) !== thread.workBranch
                            ? `作業ブランチ ${thread.workBranch}（フォルダはいま ${rootBranchOf(projectId)}）。押すと変更`
                            : '作業ブランチ。押すと変更',
                        warn: !!(thread.workBranch && rootBranchOf(projectId) && rootBranchOf(projectId) !== thread.workBranch),
                        onClick: client.setWorkBranch
                          ? () => projectId && setBranchDialog({ projectId, threadId: thread.id })
                          : undefined,
                      }
              }
              folderControl={
                !thread || project?.kind === 'inbox' || thread.branch
                  ? undefined
                  : isTask
                    ? {
                        label: thread.folder ? `${thread.folder.name}${thread.folder.missing ? '（見つかりません）' : ''}` : 'フォルダ未選択',
                        title: thread.folder
                          ? `作業フォルダ：${thread.folder.path}。押すと変更`
                          : '押すと作業フォルダを選択。選ばなければ、最初の送信で「タスク」フォルダの中に作成',
                        onClick:
                          client.setThreadFolder && client.pickProjectFolder && !client.serverMode
                            ? () => projectId && void pickTaskFolder(projectId, thread.id)
                            : undefined,
                      }
                  : {
                      label: thread.folder?.name ?? project?.name ?? '',
                      title: `作業フォルダ：${thread.folder?.path ?? project?.name ?? ''}。押すと変更`,
                      onClick: client.setThreadFolder
                        ? () => projectId && setFolderDialog({ projectId, threadId: thread.id })
                        : undefined,
                    }
              }
              archived={
                thread?.status === 'closed'
                  ? {
                      onRestore:
                        client.archiveThread && projectId
                          ? () => void archiveThread(projectId, thread.id, false).catch(() => undefined)
                          : undefined,
                    }
                  : undefined
              }
              branchMoved={thread?.branchMoved}
                branchNotice={
                  thread?.workBranch && !thread.branch && !thread.folder && projectId && rootBranchOf(projectId) !== thread.workBranch
                    ? {
                        expected: thread.workBranch,
                        current: rootBranchOf(projectId),
                        working: branchWorking,
                        onSwitch: client.switchBranch && writable ? () => void switchToWorkBranch() : undefined,
                      }
                    : undefined
                }
                emptyNote={
                  thread?.importPending
                    ? 'Claude から取り込んだスレッドです。最初の送信で元の会話の続きから始め、要約を書いてから Iolite で続けます'
                    : undefined
                }
                agentLabel={agentLabelOf(thread?.agent ?? 'claude-code')}
                agent={thread?.agent ?? 'claude-code'}
                models={models}
                agyModels={agyModels}
                agents={[
                  { kind: 'claude-code', label: 'Claude Code', icon: <AgentIcon agent="claude-code" /> },
                  ...(agy?.loggedIn ? [{ kind: 'antigravity' as const, label: 'Antigravity', icon: <AgentIcon agent="antigravity" /> }] : []),
                ]}
                onAgentChange={client.switchAgent && thread && projectId ? (a) => void switchAgent(projectId, thread.id, a) : undefined}
                agentIcon={<AgentIcon agent={thread?.agent ?? 'claude-code'} />}
                run={thread?.run ?? { permissionMode: 'auto', model: 'opus', effort: 'medium' }}
                onRunChange={(patch) => void changeRun(patch)}
                context={chat.context ?? thread?.lastContext}
                swapThreshold={swapThreshold}
                onSend={send}
                onInterrupt={() => {
                  const tid = threadId;
                  void client
                    .interrupt(tid)
                    .then((texts) => texts.length && restoreDraft(tid, texts))
                    .catch(report);
                }}
                onSendNow={client.sendQueuedNow ? () => void client.sendQueuedNow!(threadId).catch(report) : undefined}
                onCancelQueued={
                  client.cancelQueued
                    ? (id) => {
                        const tid = threadId;
                        void client.cancelQueued!(tid, id)
                          .then((r) => r.cancelled && r.text !== undefined && restoreDraft(tid, [r.text]))
                          .catch(report);
                      }
                    : undefined
                }
                onPermission={answerPermission}
                onOpenSubagent={(id) => {
                  setSubagentId(id);
                  if (!panel) panelOpened();
                  setPanel('subagents');
                }}
                onLogin={client.terminal ? login : undefined}
              />
             </CwdContext.Provider>
             </VisualFrameContext.Provider>
            </LinkActionsContext.Provider>
          )}
        </main>

        {project && (panel || terminalOpened) && (
          <aside className="right" hidden={!panel} aria-label="右パネル">
            <div className="tabs" role="tablist">
              <button
                type="button"
                role="tab"
                className={`tab${panel === 'diff' ? ' on' : ''}`}
                aria-selected={panel === 'diff'}
                onClick={() => setPanel('diff')}
              >
                <FileDiff className="s" />
                差分
                {diffCount !== undefined && <span className="n">{diffCount}</span>}
              </button>
              {client.terminal && (
                <button
                  type="button"
                  role="tab"
                  className={`tab${panel === 'terminal' ? ' on' : ''}`}
                  aria-selected={panel === 'terminal'}
                  onClick={() => openPanel('terminal')}
                >
                  <SquareTerminal className="s" />
                  ターミナル
                </button>
              )}
              {client.preview && (
                <button
                  type="button"
                  role="tab"
                  className={`tab${panel === 'browser' ? ' on' : ''}`}
                  aria-selected={panel === 'browser'}
                  onClick={() => setPanel('browser')}
                >
                  <Globe className="s" />
                  ブラウザ
                </button>
              )}
              {(subagents.length > 0 || panel === 'subagents') && (
                <button
                  type="button"
                  role="tab"
                  className={`tab${panel === 'subagents' ? ' on' : ''}`}
                  aria-selected={panel === 'subagents'}
                  onClick={() => setPanel('subagents')}
                >
                  <Bot className="s" />
                  サブエージェント
                </button>
              )}
              <span className="spacer" />
              <button type="button" className="icon-btn" onClick={() => {
                  panelClosed();
                  setPanel(undefined);
                }}
                title="閉じる"
                aria-label="右パネルを閉じる">
                <PanelRightClose />
              </button>
            </div>
            {panel === 'subagents' && (
              <CwdContext.Provider value={thread?.branch ? undefined : (thread?.folder?.path ?? project.path)}>
                <SubagentPanel runs={subagents} selected={subagentId} onSelect={setSubagentId} />
              </CwdContext.Provider>
            )}
            {panel === 'diff' && (
              <DiffPanel
                client={client}
                projectId={project.id}
                threadId={threadId}
                refreshKey={diffRefresh}
                onCount={setDiffCount}
              />
            )}
            {client.preview && (
              <div className="panel-body" hidden={panel !== 'browser'}>
                <BrowserPanel
                  api={client.preview}
                  visible={panel === 'browser'}
                  onAnnotate={setAnnotating}
                  onError={report}
                />
              </div>
            )}
            {client.terminal && terminalOpened && (
              <div className="panel-body" hidden={panel !== 'terminal'}>
                <TerminalPanel
                  key={project.id}
                  api={client.terminal}
                  projectId={project.id}
                  threadId={threadId}
                  onSendToChat={pasteToChat}
                  runRequest={loginRequest}
                />
              </div>
            )}
          </aside>
        )}

        {error && (
          <div className="error-toast" role="alert">
            <AlertCircle />
            <span>{error}</span>
            <button type="button" className="icon-btn" onClick={() => setError(undefined)} aria-label="閉じる">
              <X />
            </button>
          </div>
        )}
      </div>

      {serverOpen && client.server && server && (
        <ServerDialog
          state={server}
          busy={busyThreads.size > 0}
          onSave={(options) => client.server!.save(options)}
          onClose={() => setServerOpen(false)}
        />
      )}

      {folderOpen && client.ioliteFolder && (
        <IoliteFolderDialog api={client.ioliteFolder} onChanged={workspaceApplied} onClose={() => setFolderOpen(false)} />
      )}

      {newTaskOpen && client.createTask && (
        <NewTaskDialog
          tasksDir={ioliteFolder?.tasks}
          pickFolder={client.serverMode ? undefined : client.pickProjectFolder}
          onSubmit={async (options) => {
            threadCreated(await client.createTask!(options), newTaskOpen);
            setNewTaskOpen(undefined);
          }}
          onCancel={() => setNewTaskOpen(undefined)}
        />
      )}

      {addingProject && client.createProject && client.addProjectAt && (
        <NewProjectDialog
          parentDir={ioliteFolder?.projects}
          baseDir={ioliteFolder?.base}
          pickFolder={client.pickProjectFolder}
          onSubmit={async (options) => {
            const created = await client.createProject!(options);
            setAddingProject(false);
            projectAdded(created);
            // 作ったら、すぐに話し始められるようにする
            newThread(created.id);
          }}
          onAdd={async (folder, copy) => {
            projectAdded(await client.addProjectAt!(folder, copy));
            setAddingProject(false);
          }}
          onCancel={() => setAddingProject(false)}
        />
      )}

      {cloneOpen && client.cloneProject && (
        <CloneDialog
          initialUrl={cloneOpen.url}
          onSubmit={async (url) => {
            const added = await client.cloneProject!(url);
            setProjects(await client.listProjects());
            setCloneOpen(undefined);
            selectProject(added.id);
          }}
          onClose={() => setCloneOpen(undefined)}
        />
      )}

      {setupOpen && client.setup && (
        <SetupWizard
          api={client.setup}
          terminal={client.terminal}
          fromMenu={setupOpen === 'menu'}
          onApplied={workspaceApplied}
          onImport={client.claudeImport ? () => setImportOpen(true) : undefined}
          onClose={() => setSetupOpen(undefined)}
        />
      )}

      {parentDialog &&
        client.setThreadParent &&
        (() => {
          const rows = orderedThreads[parentDialog.projectId] ?? [];
          const target = rows.find((t) => t.id === parentDialog.threadId);
          if (!target) return null;
          return (
            <ParentDialog
              thread={target}
              threads={rows}
              working={parentWorking}
              onCancel={() => setParentDialog(undefined)}
              onSubmit={(parentId) => {
                const { projectId: pid, threadId: tid } = parentDialog;
                setParentWorking(true);
                client
                  .setThreadParent!(pid, tid, parentId)
                  .then((row) => {
                    setThreads((list) => list.map((r) => (r.id === tid ? row : r)), pid);
                    setParentDialog(undefined);
                  })
                  .catch(report)
                  .finally(() => setParentWorking(false));
              }}
            />
          );
        })()}

      {rulesOpen && rules && project && rules.projectId === project.id && (
        <RulesDialog
          projectName={project.kind === 'project' ? project.name : undefined}
          rules={rules.view}
          readOnly={!writable}
          onSave={(scope, text) => client.rules!.save(project.id, scope, text)}
          onClose={() => setRulesOpen(false)}
        />
      )}

      {archiveOpen && (
        <ArchiveDialog
          load={loadArchived}
          onClose={() => setArchiveOpen(false)}
          onOpen={(a) => {
            // 一覧に出ていなければ足してから開く（左パネルには出さない）
            setThreads((rows) => (rows.some((r) => r.id === a.thread.id) ? rows : [a.thread, ...rows]), a.projectId);
            selectThread(a.projectId, a.thread.id);
            setArchiveOpen(false);
          }}
          onRestore={(a) => archiveThread(a.projectId, a.thread.id, false)}
        />
      )}

      {folderDialog && client.setThreadFolder && (
        <FolderDialog
          threadTitle={threadsByProject[folderDialog.projectId]?.find((t) => t.id === folderDialog.threadId)?.title ?? ''}
          current={threadsByProject[folderDialog.projectId]?.find((t) => t.id === folderDialog.threadId)?.folder?.path}
          load={loadFolders}
          working={folderWorking}
          onCancel={() => setFolderDialog(undefined)}
          onSubmit={(folder) => {
            const { projectId: pid, threadId: tid } = folderDialog;
            setFolderWorking(true);
            client
              .setThreadFolder!(pid, tid, folder.root ? undefined : folder.path)
              .then((row) => {
                setThreads((rows) => rows.map((r) => (r.id === tid ? row : r)), pid);
                setDiffRefresh((n) => n + 1);
                setFolderDialog(undefined);
              })
              .catch(report)
              .finally(() => setFolderWorking(false));
          }}
        />
      )}

      {branchDialog && client.setWorkBranch && (
        <BranchDialog
          threadTitle={threadsByProject[branchDialog.projectId]?.find((t) => t.id === branchDialog.threadId)?.title ?? ''}
          workBranch={threadsByProject[branchDialog.projectId]?.find((t) => t.id === branchDialog.threadId)?.workBranch}
          load={loadBranches}
          working={branchWorkingDlg}
          folderOnly={projects.find((p) => p.id === branchDialog.projectId)?.kind === 'task'}
          onCancel={() => setBranchDialog(undefined)}
          onSubmit={(branch, switchFolder) => {
            const { projectId: pid, threadId: tid } = branchDialog;
            setBranchWorkingDlg(true);
            client
              .setWorkBranch!(pid, tid, branch, switchFolder)
              .then((res) => {
                setThreads((rows) => rows.map((r) => (r.id === tid ? res.thread : r)), pid);
                refreshRootHead(pid);
                setDiffRefresh((n) => n + 1);
                setBranchDialog(undefined);
                if (res.switchError) {
                  report(new Error(`作業ブランチは ${branch} にしましたが、フォルダは切り替えられませんでした：${res.switchError}`));
                }
              })
              .catch(report)
              .finally(() => setBranchWorkingDlg(false));
          }}
        />
      )}

      {annotating && (
        <AnnotateDialog
          image={annotating}
          onCancel={() => setAnnotating(undefined)}
          onAttach={(file) => {
            setAnnotating(undefined);
            void attach([file]);
          }}
        />
      )}

      {importOpen && client.claudeImport && (
        <ImportDialog
          api={client.claudeImport}
          ioliteFolder={client.serverMode ? undefined : ioliteFolder}
          onCancel={() => setImportOpen(false)}
          onDone={(ids) => {
            setImportOpen(false);
            void (async () => {
              setProjects(await client.listProjects());
              const target = ids.includes(projectId ?? '') ? projectId : ids[0];
              if (!target) return;
              if (target === projectId) setThreads(await client.listThreads(target), target);
              else selectProject(target);
            })().catch(report);
          }}
        />
      )}

      {newProjectOpen && thread && (
        <NewProjectDialog
          threadTitle={thread.title}
          task={isTask}
          taskFolder={taskFolder}
          parentDir={ioliteFolder?.projects ?? (inbox?.path ? `${parentOf(inbox.path)}${inbox.path.includes('\\') ? '\\' : '/'}projects` : undefined)}
          pickFolder={client.serverMode ? undefined : client.pickProjectFolder}
          onSubmit={createProject}
          onCancel={() => setNewProjectOpen(false)}
        />
      )}
    </div>
  );
}

export function App(props: AppProps) {
  return (
    <ConfirmProvider>
      <AppInner {...props} />
    </ConfirmProvider>
  );
}
