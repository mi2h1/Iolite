import { useCallback, useEffect, useMemo, useReducer, useState } from 'react';
import { chatsReducer, initialChat, pendingPermissions } from './chat-state.ts';
import type { IoliteClient, ProjectRef, RateLimitWindow, ThreadRow } from './client.ts';
import { Chat } from './components/Chat.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { StatusBar } from './components/StatusBar.tsx';
import './styles.css';

export interface AppProps {
  client: IoliteClient;
  /** セッションを入れ替えるしきい値（表示用） */
  swapThreshold?: number;
}

export function App({ client, swapThreshold = 0.4 }: AppProps) {
  const [projects, setProjects] = useState<ProjectRef[]>([]);
  const [projectId, setProjectId] = useState<string>();
  const [threads, setThreads] = useState<ThreadRow[]>([]);
  const [threadId, setThreadId] = useState<string>();
  const [chats, dispatch] = useReducer(chatsReducer, {});
  const [busyThreads, setBusyThreads] = useState<ReadonlySet<string>>(new Set());
  const [rateLimits, setRateLimits] = useState<RateLimitWindow[]>([]);
  const [error, setError] = useState<string>();

  const project = projects.find((p) => p.id === projectId);
  const thread = threads.find((t) => t.id === threadId);
  const chat = (threadId && chats[threadId]) || initialChat;

  const report = useCallback((err: unknown) => setError((err as Error).message ?? String(err)), []);

  // 最初にプロジェクトの一覧を読む
  useEffect(() => {
    client
      .listProjects()
      .then((list) => {
        setProjects(list);
        setProjectId((current) => current ?? list[0]?.id);
      })
      .catch(report);
  }, [client, report]);

  const selectProject = (id: string) => {
    if (id === projectId) return;
    setThreads([]);
    setThreadId(undefined);
    setProjectId(id);
  };

  // プロジェクトを選んだらスレッドの一覧を読む
  useEffect(() => {
    if (!projectId) return;
    client
      .listThreads(projectId)
      .then((rows) => {
        setThreads(rows);
        setThreadId(rows[0]?.id);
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

  const pendingByThread = useMemo(
    () => Object.fromEntries(Object.entries(chats).map(([id, c]) => [id, pendingPermissions(c)])),
    [chats],
  );

  return (
    <div className="app">
      <header className="top-bar">
        <span className="brand">Iolite</span>
        <span className="crumb">{project?.name ?? 'プロジェクト未選択'}</span>
        {thread && <span className="crumb">{thread.title}</span>}
        <span className="spacer" />
        {thread && (
          <>
            <span className="chip" title="担当エージェント">
              Claude Code
            </span>
            <span className="chip" title="作業場所">
              {thread.branch ?? '相談のみ'}
            </span>
          </>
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
        />

        {error && (
          <div className="error-banner" role="alert">
            {error}
            <button type="button" className="icon-button" onClick={() => setError(undefined)} aria-label="閉じる">
              ×
            </button>
          </div>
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
            <p>スレッドを選ぶか、新しく作ってください。</p>
            <button type="button" className="primary" onClick={newThread}>
              新しいスレッド
            </button>
          </div>
        ) : (
          <Chat
            key={threadId}
            chat={chat}
            onSend={send}
            onInterrupt={() => void client.interrupt(threadId).catch(report)}
            onPermission={answerPermission}
          />
        )}
      </div>

      <StatusBar
        context={chat.context ?? thread?.lastContext}
        swapThreshold={swapThreshold}
        rateLimits={rateLimits}
        runtimeLabel={client.runtimeLabel}
      />
    </div>
  );
}
