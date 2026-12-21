import {
  AlertTriangle,
  ChevronDown,
  Folder,
  FolderPlus,
  GitBranch,
  Lightbulb,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  SquarePen,
  Trash2,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ProjectListing, ThreadRow } from '../client.ts';
import { relativeTime } from '../format.ts';

export interface SidebarProps {
  projects: ProjectListing[];
  projectId?: string;
  threads: ThreadRow[];
  threadId?: string;
  busyThreads: ReadonlySet<string>;
  pendingByThread: Readonly<Record<string, number>>;
  /** 返答が終わってまだ開いていないスレッド */
  unreadThreads: ReadonlySet<string>;
  /** エラーで止まったスレッド */
  erroredThreads: ReadonlySet<string>;
  onSelectProject(id: string): void;
  onAddProject(): void;
  onSelectThread(id: string): void;
  onNewThread(): void;
  /** 新しいスレッドを作れるか（ほかの端末で編集中なら作れない）。名前の変更・削除も同じ */
  canCreate: boolean;
  onRenameThread(id: string, title: string): void;
  onDeleteThread(id: string): void;
}

function StatusMark(props: { busy: boolean; pending: number; unread: boolean; errored: boolean; branch: boolean }) {
  if (props.busy) return <span className="spin" title="返答中" />;
  if (props.pending > 0) return <span className="dot wait" title="許可待ち" />;
  if (props.errored) return <AlertTriangle className="s" />;
  if (props.unread) return <span className="dot unread" title="未読" />;
  return props.branch ? <GitBranch className="s" /> : <MessageSquare className="s" />;
}

export function Sidebar(props: SidebarProps) {
  const { projects, projectId, threads, threadId } = props;
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const inbox = projects.find((p) => p.kind === 'inbox');
  const isInbox = projectId === inbox?.id;
  // アイデアを見ているあいだも、ボタンには最後に開いたプロジェクトを出す
  const [lastProjectId, setLastProjectId] = useState<string>();
  if (projectId && !isInbox && projectId !== lastProjectId) setLastProjectId(projectId);
  const shownProject = projects.find((p) => p.id === (isInbox ? lastProjectId : projectId) && p.kind === 'project');

  // メニューの外を押したら閉じる
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [menuOpen]);

  // スレッドの行のメニュー（…のボタン・右クリック）と、名前の入力
  const [threadMenu, setThreadMenu] = useState<string>();
  const [editing, setEditing] = useState<{ id: string; value: string }>();
  const threadMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!threadMenu) return;
    const onDown = (e: MouseEvent) => {
      if (!threadMenuRef.current?.contains(e.target as Node)) setThreadMenu(undefined);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setThreadMenu(undefined);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [threadMenu]);

  const finishEdit = (commit: boolean) => {
    const e = editing;
    setEditing(undefined);
    if (!e || !commit) return;
    const title = e.value.trim();
    const current = threads.find((t) => t.id === e.id)?.title;
    if (title && title !== current) props.onRenameThread(e.id, title);
  };

  const choose = (id: string) => {
    setMenuOpen(false);
    props.onSelectProject(id);
  };

  return (
    <nav className="side" aria-label="スレッド一覧">
      <div className="proj" ref={menuRef}>
        <button
          type="button"
          className="proj-btn"
          onClick={() => setMenuOpen((o) => !o)}
          aria-expanded={menuOpen}
          aria-haspopup="menu"
          title="プロジェクトを切り替え"
        >
          <Folder />
          <span>{shownProject?.name ?? 'プロジェクトを選択'}</span>
          <ChevronDown className="s" />
        </button>
        <button
          type="button"
          className="icon-btn"
          onClick={props.onNewThread}
          disabled={!projectId || !props.canCreate}
          title="新しいスレッド"
          aria-label="新しいスレッド"
        >
          <SquarePen />
        </button>
        {menuOpen && (
          <ul className="menu" role="menu">
            {projects
              .filter((p) => p.kind === 'project')
              .map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => choose(p.id)}
                    disabled={!p.path}
                    title={p.path ? (p.summary ?? p.repoUrl) : 'この端末にフォルダがありません'}
                  >
                    <Folder className="s" />
                    <span>{p.name}</span>
                    {!p.path && <span className="muted">この端末にない</span>}
                  </button>
                </li>
              ))}
            {projects.some((p) => p.kind === 'project') && <li className="sep" role="separator" />}
            <li>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  props.onAddProject();
                }}
              >
                <FolderPlus className="s" />
                <span>フォルダを追加</span>
              </button>
            </li>
          </ul>
        )}
      </div>

      {inbox && (
        <button type="button" className={`nav-row${isInbox ? ' sel' : ''}`} onClick={() => choose(inbox.id)}>
          <Lightbulb />
          アイデア
        </button>
      )}

      <div className="side-label">{isInbox ? 'アイデアのスレッド' : 'スレッド'}</div>
      <ul className="threads">
        {threads.map((t) => {
          const busy = props.busyThreads.has(t.id);
          const pending = props.pendingByThread[t.id] ?? 0;
          const errored = props.erroredThreads.has(t.id);
          const unread = props.unreadThreads.has(t.id);
          return (
            <li key={t.id} className={`th-item${threadMenu === t.id ? ' menu-open' : ''}`}>
              {editing?.id === t.id ? (
                <div className={`th th-edit${t.id === threadId ? ' sel' : ''}`}>
                  <span className="st">
                    <StatusMark busy={busy} pending={pending} unread={unread} errored={errored} branch={!!t.branch} />
                  </span>
                  <input
                    value={editing.value}
                    onChange={(e) => setEditing({ id: t.id, value: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing) return;
                      if (e.key === 'Enter') finishEdit(true);
                      else if (e.key === 'Escape') finishEdit(false);
                    }}
                    onBlur={() => finishEdit(true)}
                    onFocus={(e) => e.target.select()}
                    autoFocus
                    maxLength={100}
                    aria-label="スレッドの名前"
                  />
                </div>
              ) : (
                <button
                  type="button"
                  className={`th${t.id === threadId ? ' sel' : ''}${t.parentId ? ' child' : ''}${unread ? ' unread' : ''}`}
                  onClick={() => props.onSelectThread(t.id)}
                  onContextMenu={(e) => {
                    if (!props.canCreate) return;
                    e.preventDefault();
                    setThreadMenu(t.id);
                  }}
                  aria-current={t.id === threadId ? 'true' : undefined}
                >
                  <span className={`st${errored && !busy && pending === 0 ? ' err' : ''}`}>
                    <StatusMark busy={busy} pending={pending} unread={unread} errored={errored} branch={!!t.branch} />
                  </span>
                  <span className="ti">{t.title}</span>
                  {pending > 0 ? (
                    <span className="tag wait">許可待ち</span>
                  ) : errored && !busy ? (
                    <span className="tag err">エラー</span>
                  ) : busy ? (
                    <span className="meta">返答中</span>
                  ) : (
                    <span className="meta">{relativeTime(t.updatedAt ?? t.createdAt)}</span>
                  )}
                  {t.now && <span className="now">{t.now}</span>}
                </button>
              )}
              {props.canCreate && editing?.id !== t.id && (
                <button
                  type="button"
                  className="th-more"
                  onClick={() => setThreadMenu((m) => (m === t.id ? undefined : t.id))}
                  aria-haspopup="menu"
                  aria-expanded={threadMenu === t.id}
                  aria-label={`${t.title} のメニュー`}
                  title="名前の変更・削除"
                >
                  <MoreHorizontal className="s" />
                </button>
              )}
              {threadMenu === t.id && (
                <div className="th-menu" role="menu" ref={threadMenuRef}>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setThreadMenu(undefined);
                      setEditing({ id: t.id, value: t.title });
                    }}
                  >
                    <Pencil className="s" />
                    名前を変更
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="danger"
                    disabled={busy}
                    onClick={() => {
                      setThreadMenu(undefined);
                      props.onDeleteThread(t.id);
                    }}
                  >
                    <Trash2 className="s" />
                    削除
                  </button>
                </div>
              )}
            </li>
          );
        })}
        {projectId && threads.length === 0 && <li className="empty-note">スレッドなし</li>}
      </ul>

    </nav>
  );
}
