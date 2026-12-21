import {
  AlertCircle,
  FileDiff,
  FolderOpen,
  GitBranch,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  ShieldOff,
  SquareTerminal,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { chatsReducer, initialChat, pendingPermissions } from './chat-state.ts';
import { AgentIcon } from './components/AgentIcon.tsx';
import { ImportDialog } from './components/ImportDialog.tsx';
import { SetupWizard } from './components/SetupWizard.tsx';
import type {
  AgentAuthStatus,
  HostProjectEvent,
  IoliteClient,
  LockView,
  PermissionDecision,
  PermissionMode,
  ProjectListing,
  RateLimitWindow,
  RunSettings,
  StagedAttachment,
  ThreadRow,
  UpdateState,
} from './client.ts';
import { AppMenu } from './components/AppMenu.tsx';
import { Chat, type ChatHeaderProps } from './components/Chat.tsx';
import { ConfirmProvider, useConfirm } from './components/ConfirmDialog.tsx';
import { DiffPanel } from './components/DiffPanel.tsx';
import { LockBanner, lockWritable } from './components/LockBanner.tsx';
import { NewProjectDialog } from './components/NewProjectDialog.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { clamp, Splitter, usePersistentWidth, useWindowWidth } from './components/Splitter.tsx';
import { StatusBar } from './components/StatusBar.tsx';
import { TerminalPanel } from './components/TerminalPanel.tsx';
import { relativeTime } from './format.ts';
import './styles.css';

type PanelTab = 'diff' | 'terminal';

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

const toggleIn = (set: ReadonlySet<string>, id: string, on: boolean): ReadonlySet<string> => {
  if (set.has(id) === on) return set;
  const next = new Set(set);
  if (on) next.add(id);
  else next.delete(id);
  return next;
};

/** パスの区切りを見て、親フォルダを返す（アイデアの隣にプロジェクトを作るため） */
const parentOf = (p: string) => p.replace(/[\\/][^\\/]*$/, '');

function AppInner({ client, swapThreshold = 0.4 }: AppProps) {
  const confirm = useConfirm();
  const [projects, setProjects] = useState<ProjectListing[]>([]);
  const [projectId, setProjectId] = useState<string>();
  const [threads, setThreads] = useState<ThreadRow[]>([]);
  const [threadId, setThreadId] = useState<string>();
  const [chats, dispatch] = useReducer(chatsReducer, {});
  const [busyThreads, setBusyThreads] = useState<ReadonlySet<string>>(new Set());
  const [unreadThreads, setUnreadThreads] = useState<ReadonlySet<string>>(new Set());
  const [erroredThreads, setErroredThreads] = useState<ReadonlySet<string>>(new Set());
  const [rateLimits, setRateLimits] = useState<RateLimitWindow[]>([]);
  const [error, setError] = useState<string>();
  /** 右パネルで開いているタブ（閉じていれば undefined） */
  const [panel, setPanel] = useState<PanelTab>();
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
  const [lockWorking, setLockWorking] = useState(false);
  /** 実装の開始・プロジェクトへの変更の処理中 */
  const [implWorking, setImplWorking] = useState(false);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  /** アプリの名前と版（開発版は「Iolite Dev」と出す） */
  const [appInfo, setAppInfo] = useState<{ name: string; version: string; dev: boolean }>();
  useEffect(() => {
    void client.appInfo?.().then(setAppInfo).catch(() => undefined);
  }, [client]);
  /** アプリの更新の状態と、「最新版です」を出すか（メニューから確かめた直後だけ） */
  const [update, setUpdate] = useState<UpdateState>();
  const [showLatest, setShowLatest] = useState(false);
  /** Claude からのインポートの画面 */
  const [importOpen, setImportOpen] = useState(false);
  /** Claude Code CLI のログイン状態 */
  const [agent, setAgent] = useState<AgentAuthStatus>();
  /** ターミナルでログインを始める依頼（番号が変わるたびに新しいターミナルを開く） */
  const [loginRequest, setLoginRequest] = useState<{ key: number; run: 'claude-login' }>();

  const project = projects.find((p) => p.id === projectId);
  const inbox = projects.find((p) => p.kind === 'inbox');
  const lock = projectId ? locks[projectId] : undefined;
  const writable = lockWritable(lock);

  // 左右の列の幅（仕切りで変えられる。端末に覚えておく）
  const windowWidth = useWindowWidth();
  const [sideWidth, setSideWidth] = usePersistentWidth('iolite.sideWidth', SIDE.default);
  /** 左パネル（スレッド一覧）を隠しているか。端末に覚えておく */
  const [sideHidden, setSideHidden] = useState(() => globalThis.localStorage?.getItem('iolite.sideHidden') === '1');
  const toggleSide = useCallback(() => {
    setSideHidden((h) => {
      globalThis.localStorage?.setItem('iolite.sideHidden', h ? '0' : '1');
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
  const thread = threads.find((t) => t.id === threadId);
  const chat = (threadId && chats[threadId]) || initialChat;

  // イベントの受け口から「今開いているスレッド」を見るため
  const threadIdRef = useRef(threadId);
  useEffect(() => {
    threadIdRef.current = threadId;
  }, [threadId]);

  const report = useCallback((err: unknown) => setError((err as Error).message ?? String(err)), []);

  // 初期設定：作業フォルダがまだなければウィザードを出し、用意できるまで一覧は読まない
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
    setThreads([]);
    setThreadId(undefined);
    setWorkspaceReady(true);
    setWorkspaceKey((k) => k + 1);
  };

  // 最初にプロジェクトの一覧を読む
  useEffect(() => {
    if (!workspaceReady) return;
    client
      .listProjects()
      .then((list) => {
        setProjects(list);
        // 起動時は、この端末にあるプロジェクトを優先して開く（なければアイデア）
        setProjectId((current) => current ?? (list.find((p) => p.kind === 'project' && p.path) ?? list.find((p) => p.path))?.id);
      })
      .catch(report);
  }, [client, report, workspaceReady, workspaceKey]);

  const selectProject = (id: string) => {
    if (id === projectId) return;
    setThreads([]);
    setThreadId(undefined);
    setDiffCount(undefined);
    setProjectId(id);
  };

  const selectThread = (id: string) => {
    setThreadId(id);
    setUnreadThreads((s) => toggleIn(s, id, false));
  };

  // ログイン状態は、起動したときと、ウィンドウに戻ってきたとき（ログインを済ませたあとなど）に読み直す
  useEffect(() => {
    if (!client.agentStatus) return;
    const load = () => void client.agentStatus?.().then(setAgent).catch(() => undefined);
    load();
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, [client]);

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

  // ロックと同期のイベント
  useEffect(
    () =>
      client.onProjectEvent(({ projectId: id, event }) => {
        if (event.type === 'lock') setLocks((m) => ({ ...m, [id]: event.lock }));
        else setSyncs((m) => ({ ...m, [id]: event }));
      }),
    [client],
  );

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
        setThreads(rows);
        // 選んでいるスレッドがこのプロジェクトにあればそのまま（アイデアから移した直後など）
        setThreadId((current) => (current && rows.some((r) => r.id === current) ? current : rows[0]?.id));
      })
      .catch(report);
  }, [client, projectId, report]);

  // エンジンからのイベント
  useEffect(
    () =>
      client.onEvent(({ threadId: id, event }) => {
        dispatch({ threadId: id, action: { type: 'event', event } });
        if (event.type === 'busy') {
          setBusyThreads((s) => toggleIn(s, id, event.busy));
          if (event.busy) {
            setErroredThreads((s) => toggleIn(s, id, false));
          } else {
            // 返答が終わった：開いていないスレッドは未読に。ファイルが変わったかもしれないので差分を読み直す
            if (id !== threadIdRef.current) setUnreadThreads((s) => toggleIn(s, id, true));
            setDiffRefresh((n) => n + 1);
          }
        } else if (event.type === 'error' || event.type === 'exited') {
          setErroredThreads((s) => toggleIn(s, id, true));
        } else if (event.type === 'run_settings') {
          setThreads((rows) => rows.map((r) => (r.id === id ? { ...r, run: event.run } : r)));
        } else if (event.type === 'thread_updated') {
          setThreads((rows) => rows.map((r) => (r.id === event.thread.id ? event.thread : r)));
        } else if (event.type === 'rate_limit') {
          setRateLimits(event.windows);
        }
      }),
    [client],
  );

  // スレッドを開いたら履歴を読む（一度だけ）
  useEffect(() => {
    if (!projectId || !threadId || chats[threadId]?.historyLoaded) return;
    client
      .loadHistory(projectId, threadId)
      .then((entries) => dispatch({ threadId, action: { type: 'history', entries } }))
      .catch(report);
    // chats は読み込み済みかどうかを見るだけなので、変わるたびに読み直さない
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, projectId, threadId, report]);

  const addProject = () => {
    client
      .addProject()
      .then((p) => {
        if (!p) return;
        setProjects((list) => (list.some((x) => x.id === p.id) ? list : [...list, p]));
        selectProject(p.id);
      })
      .catch(report);
  };

  const newThread = () => {
    if (!projectId) return;
    client
      .createThread(projectId)
      .then((row) => {
        setThreads((rows) => [row, ...rows]);
        setThreadId(row.id);
        dispatch({ threadId: row.id, action: { type: 'history', entries: [] } });
      })
      .catch(report);
  };

  const send = (text: string) => {
    if (!projectId || !threadId) return;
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

  const removeAttachment = (attachmentId: string) => {
    if (!threadId) return;
    const id = threadId;
    setAttached((a) => ({ ...a, [id]: (a[id] ?? []).filter((f) => f.id !== attachmentId) }));
    void client.attachments?.discard(attachmentId).catch(() => undefined);
  };

  const answerPermission = useCallback(
    (requestId: string, behavior: 'allow' | 'deny', extra?: { mode?: PermissionMode; message?: string }) => {
      if (!threadId) return;
      dispatch({ threadId, action: { type: 'permission_resolved', requestId, behavior } });
      const decision: PermissionDecision =
        behavior === 'allow'
          ? { behavior, ...(extra?.mode ? { mode: extra.mode } : {}) }
          : { behavior, message: extra?.message ?? '作者が拒否しました' };
      client.respondPermission(threadId, requestId, decision).catch(report);
    },
    [client, threadId, report],
  );

  const renameThread = async (id: string, title: string) => {
    if (!projectId) return;
    // 先に画面へ反映し、エンジンの答えで確定する
    setThreads((rows) => rows.map((r) => (r.id === id ? { ...r, title } : r)));
    try {
      const row = await client.renameThread(projectId, id, title);
      setThreads((rows) => rows.map((r) => (r.id === id ? row : r)));
    } catch (err) {
      report(err);
      setThreads(await client.listThreads(projectId));
    }
  };

  const deleteThread = async (id: string) => {
    if (!projectId) return;
    const target = threads.find((t) => t.id === id);
    const ok = await confirm({
      title: 'スレッドを削除しますか？',
      body: target?.branch
        ? '会話・要約・ログを削除します。作業場所（ブランチと worktree）は残ります。'
        : '会話・要約・ログを削除します。',
      targets: [{ label: 'スレッド', value: target?.title ?? id }],
      confirmLabel: '削除',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await client.deleteThread(projectId, id);
      setThreads((rows) => rows.filter((r) => r.id !== id));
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
    setThreads((rows) => rows.map((r) => (r.id === id ? { ...r, run: { ...r.run, ...patch } } : r)));
    try {
      const run = await client.setRunSettings(projectId, id, patch);
      setThreads((rows) => rows.map((r) => (r.id === id ? { ...r, run } : r)));
    } catch (err) {
      report(err);
      setThreads(await client.listThreads(projectId));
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
        setThreads(await client.listThreads(projectId));
      })
      .catch(report)
      .finally(() => setLockWorking(false));
  };

  /** 「実装を開始」（アイデアでは「プロジェクトに変更」） */
  const startImplementation = async () => {
    if (!project || !threadId || !thread) return;
    if (project.kind === 'inbox') {
      setNewProjectOpen(true);
      return;
    }
    const root = project.path ?? '';
    const sep = root.includes('\\') ? '\\' : '/';
    const repoName = root.split(/[\\/]/).pop() ?? '';
    const ok = await confirm({
      title: '実装を開始しますか？',
      body: 'このスレッド用の作業場所（ブランチ）を作成し、以降はそこで作業します。',
      targets: [
        { label: 'ブランチ', value: `iolite/${threadId}` },
        { label: '場所', value: `${parentOf(root)}${sep}${repoName}.worktrees${sep}${threadId}` },
      ],
      confirmLabel: '実装を開始',
      icon: GitBranch,
    });
    if (!ok) return;
    setImplWorking(true);
    client
      .startImplementation(project.id, threadId)
      .then((row) => {
        setThreads((rows) => rows.map((r) => (r.id === row.id ? row : r)));
        setDiffRefresh((n) => n + 1);
      })
      .catch(report)
      .finally(() => setImplWorking(false));
  };

  /** アイデアのスレッドから新しいプロジェクトを作る */
  const createProject = (options: { name: string; github: boolean }) => {
    if (!threadId) return;
    const movedThreadId = threadId;
    setImplWorking(true);
    client
      .createProjectFromInbox(movedThreadId, options)
      .then(async ({ project: created }) => {
        setNewProjectOpen(false);
        setProjects(await client.listProjects());
        // 新しいプロジェクトに切り替えて、移したスレッドを開く（一覧は切り替えのときに読み直す）
        setThreads([]);
        setThreadId(movedThreadId);
        setProjectId(created.id);
      })
      .catch(report)
      .finally(() => setImplWorking(false));
  };

  /** Claude Code CLI のログインを、アプリ内のターミナルで始める */
  const login = () => {
    if (!project || !client.terminal) return;
    setTerminalOpened(true);
    setPanel('terminal');
    setLoginRequest((r) => ({ key: (r?.key ?? 0) + 1, run: 'claude-login' }));
  };

  const openPanel = (tab: PanelTab) => {
    if (tab === 'terminal') setTerminalOpened(true);
    setPanel((current) => (current === tab ? undefined : tab));
  };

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

  const header: ChatHeaderProps | undefined = thread && {
    title: thread.title,
    place: thread.branch
      ? { kind: 'branch', label: thread.branch }
      : project?.kind === 'inbox'
        ? { kind: 'inbox', label: 'アイデア' }
        : { kind: 'consult', label: '相談のみ' },
    action:
      !thread.branch && writable
        ? {
            label: project?.kind === 'inbox' ? 'プロジェクトに変更' : '実装を開始',
            onClick: () => void startImplementation(),
            busy: implWorking,
            disabled: chat.busy,
          }
        : undefined,
  };

  return (
    <div className="app">
      <header className={`top${client.platform === 'darwin' ? ' mac' : ''}`}>
        <span className="brand">
          <span className={`logo${appInfo?.dev ? ' dev' : ''}`} aria-hidden="true" />
          {appInfo?.name ?? 'Iolite'}
        </span>
        <AppMenu
          onCommand={client.appCommand}
          onAddProject={addProject}
          onNewThread={newThread}
          canNewThread={!!projectId && writable}
          onLogin={client.terminal && project ? login : undefined}
          onImport={client.claudeImport ? () => setImportOpen(true) : undefined}
          onCheckUpdate={client.updates ? checkUpdate : undefined}
          onSetup={client.setup ? () => setSetupOpen('menu') : undefined}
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
        {project && (
          <div className="group">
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
        )}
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
            projects={projects}
            projectId={projectId}
            threads={threads}
            threadId={threadId}
            busyThreads={busyThreads}
            pendingByThread={pendingByThread}
            unreadThreads={unreadThreads}
            erroredThreads={erroredThreads}
            onSelectProject={selectProject}
            onAddProject={addProject}
            onSelectThread={selectThread}
            onNewThread={newThread}
            canCreate={writable}
            onRenameThread={(id, title) => void renameThread(id, title)}
            onDeleteThread={(id) => void deleteThread(id)}
          />
        )}

        <main className="center">
          {project && (
            <LockBanner
              lock={lock}
              working={lockWorking}
              onRefresh={() => void lockAction('refresh')}
              onTakeOver={() => void lockAction('takeOver')}
            />
          )}
          {!project ? (
            <div className="placeholder">
              <FolderOpen />
              <p>プロジェクトなし</p>
              <button type="button" className="btn primary" onClick={addProject}>
                フォルダを追加
              </button>
            </div>
          ) : !threadId || !header ? (
            <div className="placeholder">
              <p>スレッドなし</p>
              {writable && (
                <button type="button" className="btn primary" onClick={newThread}>
                  新しいスレッド
                </button>
              )}
            </div>
          ) : (
            <Chat
              key={threadId}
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
              emptyNote={
                thread?.importPending
                  ? 'Claude から取り込んだスレッドです。最初の送信で元の会話の続きから始め、要約を書いてから Iolite で続けます'
                  : undefined
              }
              agentLabel="Claude Code"
              agentIcon={<AgentIcon />}
              run={thread?.run ?? { permissionMode: 'default' }}
              onRunChange={(patch) => void changeRun(patch)}
              context={chat.context ?? thread?.lastContext}
              swapThreshold={swapThreshold}
              onSend={send}
              onInterrupt={() => void client.interrupt(threadId).catch(report)}
              onPermission={answerPermission}
              onLogin={client.terminal ? login : undefined}
            />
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
              <span className="spacer" />
              <button type="button" className="icon-btn" onClick={() => setPanel(undefined)} title="閉じる" aria-label="右パネルを閉じる">
                <PanelRightClose />
              </button>
            </div>
            {panel === 'diff' && (
              <DiffPanel
                client={client}
                projectId={project.id}
                threadId={threadId}
                refreshKey={diffRefresh}
                onCount={setDiffCount}
              />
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

      <StatusBar
        lock={lock}
        sync={projectId ? syncs[projectId] : undefined}
        rateLimits={rateLimits}
        onSaveNow={projectId && writable ? () => void client.saveNow(projectId).catch(report) : undefined}
        agent={agent}
        onLogin={client.terminal && project ? login : undefined}
        update={update}
        showLatest={showLatest}
        onInstallUpdate={() => client.updates?.install()}
      />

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

      {importOpen && client.claudeImport && (
        <ImportDialog
          api={client.claudeImport}
          onCancel={() => setImportOpen(false)}
          onDone={(ids) => {
            setImportOpen(false);
            void (async () => {
              setProjects(await client.listProjects());
              const target = ids.includes(projectId ?? '') ? projectId : ids[0];
              if (!target) return;
              if (target === projectId) setThreads(await client.listThreads(target));
              else selectProject(target);
            })().catch(report);
          }}
        />
      )}

      {newProjectOpen && thread && (
        <NewProjectDialog
          threadTitle={thread.title}
          parentDir={inbox?.path ? parentOf(inbox.path) : undefined}
          working={implWorking}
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
