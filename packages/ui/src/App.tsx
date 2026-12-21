import { useCallback, useEffect, useMemo, useReducer, useState } from 'react';
import { chatsReducer, initialChat, pendingPermissions } from './chat-state.ts';
import type { HostProjectEvent, IoliteClient, LockView, ProjectListing, RateLimitWindow, ThreadRow } from './client.ts';
import { Chat } from './components/Chat.tsx';
import { DiffPanel } from './components/DiffPanel.tsx';
import { LockBanner, lockWritable } from './components/LockBanner.tsx';
import { NewProjectDialog } from './components/NewProjectDialog.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { StatusBar } from './components/StatusBar.tsx';
import { TerminalPanel } from './components/TerminalPanel.tsx';
import './styles.css';

type PanelTab = 'diff' | 'terminal';

export interface AppProps {
  client: IoliteClient;
  /** セッションを入れ替えるしきい値（表示用） */
  swapThreshold?: number;
}

export function App({ client, swapThreshold = 0.4 }: AppProps) {
  const [projects, setProjects] = useState<ProjectListing[]>([]);
  const [projectId, setProjectId] = useState<string>();
  const [threads, setThreads] = useState<ThreadRow[]>([]);
  const [threadId, setThreadId] = useState<string>();
  const [chats, dispatch] = useReducer(chatsReducer, {});
  const [busyThreads, setBusyThreads] = useState<ReadonlySet<string>>(new Set());
  const [rateLimits, setRateLimits] = useState<RateLimitWindow[]>([]);
  const [error, setError] = useState<string>();
  /** 右パネルで開いているタブ（閉じていれば undefined） */
  const [panel, setPanel] = useState<PanelTab>();
  /** ターミナルを一度でも開いたか（開いたら、タブを切り替えても中身を残す） */
  const [terminalOpened, setTerminalOpened] = useState(false);
  /** 差分を読み直すきっかけ（返答が終わるたびに増やす） */
  const [diffRefresh, setDiffRefresh] = useState(0);
  /** スレッドごとの入力中の文 */
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  /** プロジェクトごとのロックの状態 */
  const [locks, setLocks] = useState<Record<string, LockView>>({});
  /** プロジェクトごとの同期の状態 */
  const [syncs, setSyncs] = useState<Record<string, Extract<HostProjectEvent['event'], { type: 'sync' }>>>({});
  const [lockWorking, setLockWorking] = useState(false);
  /** 「ここで実装を始める」の処理中 */
  const [implWorking, setImplWorking] = useState(false);
  /** 新しいプロジェクトを作る画面を開いているか */
  const [newProjectOpen, setNewProjectOpen] = useState(false);

  const project = projects.find((p) => p.id === projectId);
  const lock = projectId ? locks[projectId] : undefined;
  const writable = lockWritable(lock);
  const thread = threads.find((t) => t.id === threadId);
  const chat = (threadId && chats[threadId]) || initialChat;

  const report = useCallback((err: unknown) => setError((err as Error).message ?? String(err)), []);

  // 最初にプロジェクトの一覧を読む
  useEffect(() => {
    client
      .listProjects()
      .then((list) => {
        setProjects(list);
        setProjectId((current) => current ?? list.find((p) => p.path)?.id);
      })
      .catch(report);
  }, [client, report]);

  const selectProject = (id: string) => {
    if (id === projectId) return;
    setThreads([]);
    setThreadId(undefined);
    setProjectId(id);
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
        // 選んでいるスレッドがこのプロジェクトにあればそのまま（受付箱から移した直後など）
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
          setBusyThreads((prev) => {
            const next = new Set(prev);
            if (event.busy) next.add(id);
            else next.delete(id);
            return next;
          });
          // 返答が終わったら、ファイルが変わっているかもしれないので差分を読み直す
          if (!event.busy) setDiffRefresh((n) => n + 1);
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
    dispatch({ threadId, action: { type: 'local_user', text } });
    client.send(projectId, threadId, text).catch(report);
  };

  const answerPermission = (requestId: string, behavior: 'allow' | 'deny') => {
    if (!threadId) return;
    dispatch({ threadId, action: { type: 'permission_resolved', requestId, behavior } });
    const decision = behavior === 'allow' ? { behavior } : { behavior, message: '作者が拒否しました' };
    client.respondPermission(threadId, requestId, decision).catch(report);
  };

  /** ロックの再確認・引き取り。終わったらスレッドの一覧も読み直す（ほかの端末の進みを反映） */
  const lockAction = (kind: 'refresh' | 'takeOver') => {
    if (!projectId) return;
    if (
      kind === 'takeOver' &&
      !window.confirm('ほかの端末のロックを引き取ります。その端末で作業中の内容は、最後に保存された時点までになります。よろしいですか？')
    ) {
      return;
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

  /** 「ここで実装を始める」 */
  const startImplementation = () => {
    if (!project || !threadId || !thread) return;
    if (project.kind === 'inbox') {
      setNewProjectOpen(true);
      return;
    }
    if (!window.confirm(`このスレッドに作業場所（ブランチ iolite/${threadId}）を作って、実装を始めます。よろしいですか？`)) return;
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

  /** 受付箱のスレッドから新しいプロジェクトを作る */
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

  const togglePanel = (tab: PanelTab) => {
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

  return (
    <div className="app">
      <header className="top-bar">
        <span className="brand">
          <span className="logo" aria-hidden="true" />
          Iolite
        </span>
        <span className="crumb">{project?.name ?? 'プロジェクト未選択'}</span>
        {thread && <span className="crumb crumb-thread">{thread.title}</span>}
        <span className="spacer" />
        {thread && (
          <>
            <span className="chip" title="担当エージェント">
              Claude Code
            </span>
            <span className="chip" title="作業場所">
              {thread.branch ?? (project?.kind === 'inbox' ? '受付箱' : '相談のみ')}
            </span>
            {!thread.branch && writable && (
              <button
                type="button"
                className="small primary"
                onClick={startImplementation}
                disabled={implWorking || chat.busy}
                title={
                  project?.kind === 'inbox'
                    ? '新しいプロジェクト（リポジトリ）を作って、このスレッドで実装を始める'
                    : 'このスレッドに作業場所（ブランチ）を作って、実装を始める'
                }
              >
                {implWorking ? '準備中…' : 'ここで実装を始める'}
              </button>
            )}
          </>
        )}
        {project && (
          <span className="panel-buttons">
            <button
              type="button"
              className={`small${panel === 'diff' ? ' pressed' : ''}`}
              aria-pressed={panel === 'diff'}
              onClick={() => togglePanel('diff')}
            >
              差分
            </button>
            {client.terminal && (
              <button
                type="button"
                className={`small${panel === 'terminal' ? ' pressed' : ''}`}
                aria-pressed={panel === 'terminal'}
                onClick={() => togglePanel('terminal')}
              >
                ターミナル
              </button>
            )}
          </span>
        )}
      </header>

      <div className="main">
        <Sidebar
          projects={projects}
          projectId={projectId}
          threads={threads}
          threadId={threadId}
          busyThreads={busyThreads}
          pendingByThread={pendingByThread}
          onSelectProject={selectProject}
          onAddProject={addProject}
          onSelectThread={setThreadId}
          onNewThread={newThread}
          canCreate={writable}
        />

        {error && (
          <div className="error-banner" role="alert">
            {error}
            <button type="button" className="icon-button" onClick={() => setError(undefined)} aria-label="閉じる">
              ×
            </button>
          </div>
        )}

        <div className="center">
          {project && (
            <LockBanner
              lock={lock}
              working={lockWorking}
              onRefresh={() => lockAction('refresh')}
              onTakeOver={() => lockAction('takeOver')}
            />
          )}
          {!project ? (
            <div className="placeholder">
              <p>プロジェクト（git リポジトリのフォルダ）を追加してください。</p>
              <button type="button" className="primary" onClick={addProject}>
                フォルダを開く
              </button>
            </div>
          ) : !threadId ? (
            <div className="placeholder">
              <p>{writable ? 'スレッドを選ぶか、新しく作ってください。' : 'スレッドを選んでください。'}</p>
              {writable && (
                <button type="button" className="primary" onClick={newThread}>
                  新しいスレッド
                </button>
              )}
            </div>
          ) : (
            <Chat
              key={threadId}
              chat={chat}
              draft={drafts[threadId] ?? ''}
              onDraftChange={setDraft}
              readOnly={!writable}
              onSend={send}
              onInterrupt={() => void client.interrupt(threadId).catch(report)}
              onPermission={answerPermission}
            />
          )}
        </div>

        {project && (panel || terminalOpened) && (
          <aside className="right-panel" hidden={!panel} aria-label="右パネル">
            {panel === 'diff' && <DiffPanel client={client} projectId={project.id} threadId={threadId} refreshKey={diffRefresh} />}
            {client.terminal && terminalOpened && (
              <div className="panel-slot" hidden={panel !== 'terminal'}>
                <TerminalPanel key={project.id} api={client.terminal} projectId={project.id} threadId={threadId} onSendToChat={pasteToChat} />
              </div>
            )}
          </aside>
        )}
      </div>

      <StatusBar
        context={chat.context ?? thread?.lastContext}
        swapThreshold={swapThreshold}
        rateLimits={rateLimits}
        runtimeLabel={client.runtimeLabel}
        lock={lock}
        sync={projectId ? syncs[projectId] : undefined}
        onSaveNow={projectId && writable ? () => void client.saveNow(projectId).catch(report) : undefined}
      />
      {newProjectOpen && thread && (
        <NewProjectDialog
          threadTitle={thread.title}
          working={implWorking}
          onSubmit={createProject}
          onCancel={() => setNewProjectOpen(false)}
        />
      )}
    </div>
  );
}
