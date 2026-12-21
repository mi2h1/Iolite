import type { ProjectListing, ThreadRow } from '../client.ts';

export interface SidebarProps {
  projects: ProjectListing[];
  projectId?: string;
  threads: ThreadRow[];
  threadId?: string;
  busyThreads: ReadonlySet<string>;
  pendingByThread: Readonly<Record<string, number>>;
  onSelectProject(id: string): void;
  onAddProject(): void;
  onSelectThread(id: string): void;
  onNewThread(): void;
  /** 新しいスレッドを作れるか（ほかの端末で使用中なら作れない） */
  canCreate?: boolean;
}

export function Sidebar(props: SidebarProps) {
  const { projects, projectId, threads, threadId } = props;
  return (
    <nav className="sidebar" aria-label="スレッド一覧">
      <div className="sidebar-project">
        <select
          aria-label="プロジェクト"
          value={projectId ?? ''}
          onChange={(e) => props.onSelectProject(e.target.value)}
          disabled={projects.length === 0}
        >
          {projects.length === 0 && <option value="">プロジェクトなし</option>}
          {projects.map((p) => (
            <option key={p.id} value={p.id} disabled={!p.path} title={p.summary ?? p.repoUrl}>
              {p.name}
              {!p.path && '（この端末にない）'}
            </option>
          ))}
        </select>
        <button type="button" className="icon-button" title="フォルダを開いてプロジェクトを追加" onClick={props.onAddProject}>
          ＋
        </button>
      </div>

      <button type="button" className="new-thread" onClick={props.onNewThread} disabled={!projectId || props.canCreate === false}>
        新しいスレッド
      </button>

      <ul className="thread-list">
        {threads.map((t) => {
          const busy = props.busyThreads.has(t.id);
          const pending = props.pendingByThread[t.id] ?? 0;
          return (
            <li key={t.id}>
              <button
                type="button"
                className={`thread-item${t.id === threadId ? ' selected' : ''}${t.parentId ? ' child' : ''}`}
                onClick={() => props.onSelectThread(t.id)}
                aria-current={t.id === threadId ? 'true' : undefined}
              >
                <span className="thread-title">
                  <span className={`status-dot${busy ? ' busy' : ''}${pending > 0 ? ' waiting' : ''}`} aria-hidden="true" />
                  <span className="thread-title-text">{t.title}</span>
                  {pending > 0 && <span className="badge" title="許可の確認を待っています">許可待ち</span>}
                </span>
                {t.now && <span className="thread-now">{t.now}</span>}
              </button>
            </li>
          );
        })}
        {projectId && threads.length === 0 && <li className="muted empty-note">スレッドはまだありません</li>}
      </ul>
    </nav>
  );
}
