/**
 * 左パネル：プロジェクトの一覧と、その中のスレッドのツリー。
 * - 「アイデア」はいちばん上に固定。プロジェクトは読み込んだ順で、ドラッグで並べ替えられる
 * - プロジェクトの行を押すと開閉する（開閉は端末に覚えておく）
 * - スレッドも、同じ親の子どうし（親なしは親なしどうし）でドラッグして並べ替えられる
 * - スレッドの行の「…」か右クリックで、名前の変更・削除
 */
import {
  Archive,
  GitFork,
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Lightbulb,
  MoreHorizontal,
  Pencil,
  Plus,
  SquareCheck,
  Trash2,
} from 'lucide-react';
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react';
import type { ProjectListing, ThreadRow } from '../client.ts';
import { relativeTime } from '../format.ts';
import { viewStore } from '../view-store.ts';

export interface SidebarProps {
  /** 一番下に固定して出すもの（利用上限と保存状況） */
  footer?: ReactNode;
  /** スレッドを名前だけで出す（要約の1行を出さない） */
  compact?: boolean;
  /** アイデアを含むプロジェクト（プロジェクトは並べ替えた順） */
  projects: ProjectListing[];
  /** 開いているプロジェクト */
  projectId?: string;
  threadsByProject: Readonly<Record<string, ThreadRow[]>>;
  expanded: ReadonlySet<string>;
  threadId?: string;
  busyThreads: ReadonlySet<string>;
  pendingByThread: Readonly<Record<string, number>>;
  /** 待っているのが、許可ではなく質問への答えだけのスレッド */
  askingThreads: ReadonlySet<string>;
  /** 返答は終わったが、裏の作業（サブエージェントなど）が続いているスレッド */
  backgroundThreads: ReadonlyMap<string, 'agent' | 'command'>;
  /** 返答が終わってまだ開いていないスレッド */
  unreadThreads: ReadonlySet<string>;
  /** エラーで止まったスレッド */
  erroredThreads: ReadonlySet<string>;
  /** そのプロジェクトで書き込めるか（ほかの端末で編集中なら作成・名前の変更・削除はできない） */
  canEdit(projectId: string): boolean;
  onToggleProject(id: string): void;
  /** プロジェクトを追加する。project はこの端末（サーバー）にまだないもの */
  onAddProject(project?: ProjectListing): void;
  /** サーバーモードか（「この端末にない」の文言を変える） */
  serverMode?: boolean;
  onSelectThread(projectId: string, threadId: string): void;
  onNewThread(projectId: string): void;
  onRenameThread(projectId: string, threadId: string, title: string): void;
  onDeleteThread(projectId: string, threadId: string): void;
  /** 「ブランチを分ける」（アイデアでは「プロジェクトに変更」）。使えない環境では undefined */
  onSplitThread?(projectId: string, threadId: string): void;
  /** 親スレッドを選ぶ画面を開く（使えない環境では undefined） */
  onSetParent?(projectId: string, threadId: string): void;
  /** スレッドをアーカイブする（使えない環境では undefined） */
  onArchiveThread?(projectId: string, threadId: string): void;

  /** プロジェクトの並べ替え（アイデアを除いた ID の並び） */
  onReorder(ids: string[]): void;
  /** スレッドの並べ替え：id を target の前（after なら後ろ）へ移す */
  onMoveThread(projectId: string, id: string, target: string, after: boolean): void;
}

function StatusMark(props: {
  busy: boolean;
  pending: number;
  /** 待っているのが質問への答えだけ */
  asking: boolean;
  /** 裏の作業が続いている */
  background: 'agent' | 'command' | undefined;
  unread: boolean;
  errored: boolean;
  branch: boolean;
  /** 子のスレッド（罫線の先の塗った点にする） */
  child?: boolean;
}) {
  if (props.busy) return <span className="spin" title="返答中" />;
  if (props.pending > 0) return <span className="dot wait" title={props.asking ? '回答待ち' : '許可待ち'} />;
  if (props.background) return <span className="spin" title={props.background === 'agent' ? 'サブエージェントに依頼中' : 'バックグラウンドで実行中'} />;
  if (props.errored) return <AlertTriangle className="s" />;
  if (props.unread) return <span className="dot unread" title="未読" />;
  if (props.branch) return <GitBranch className="s" />;
  // ふだんは丸。子は罫線の先の小さな塗った点
  return <span className={`node${props.child ? ' leaf' : ''}`} />;
}

export function Sidebar(props: SidebarProps) {
  const { projects, projectId, threadsByProject, expanded, threadId } = props;
  const inbox = projects.find((p) => p.kind === 'inbox');
  const tasks = projects.find((p) => p.kind === 'task');
  /** アイデアとタスク：並べ替えも親子もなく、育ったらプロジェクトに変える */
  const isFixed = (pid: string) => pid === inbox?.id || pid === tasks?.id;
  const others = projects.filter((p) => p.kind === 'project');

  // スレッドの行のメニュー（…のボタン・右クリック）と、名前の入力
  const [threadMenu, setThreadMenu] = useState<string>();
  const [editing, setEditing] = useState<{ projectId: string; id: string; value: string }>();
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
    const current = threadsByProject[e.projectId]?.find((t) => t.id === e.id)?.title;
    if (title && title !== current) props.onRenameThread(e.projectId, e.id, title);
  };

  // プロジェクトのドラッグでの並べ替え
  const [dragging, setDragging] = useState<string>();
  const [dropTarget, setDropTarget] = useState<{ id: string; after: boolean }>();
  const drop = () => {
    if (!dragging || !dropTarget || dragging === dropTarget.id) return;
    const ids = others.map((p) => p.id).filter((id) => id !== dragging);
    const at = ids.indexOf(dropTarget.id) + (dropTarget.after ? 1 : 0);
    ids.splice(at, 0, dragging);
    props.onReorder(ids);
  };

  // スレッドのドラッグでの並べ替え。group は同じ親の子どうしの目印（この中でだけ動かせる）
  const [threadDrag, setThreadDrag] = useState<{ id: string; group: string }>();
  const [threadDrop, setThreadDrop] = useState<{ id: string; after: boolean }>();
  const endThreadDrag = () => {
    setThreadDrag(undefined);
    setThreadDrop(undefined);
  };

  // 子のスレッドを畳んでいる親（端末に覚えておく）
  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    try {
      const raw = viewStore.getItem('iolite.collapsedThreads');
      return new Set(raw ? (JSON.parse(raw) as string[]) : []);
    } catch {
      return new Set();
    }
  });
  const toggleCollapsed = (id: string) =>
    setCollapsed((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      viewStore.setItem('iolite.collapsedThreads', JSON.stringify([...next]));
      return next;
    });

  /** スレッドを親子のツリーで並べる（親がアーカイブ・削除されていれば、いちばん上に出す） */
  const renderTree = (pid: string, rows: ThreadRow[], editable: boolean, flat = false) => {
    const visible = rows.filter((t) => t.status !== 'closed');
    // アイデアは親子を作らないので、平らに並べる
    const ids = flat ? new Set<string>() : new Set(visible.map((t) => t.id));
    const childrenOf = (id: string) => (flat ? [] : visible.filter((t) => t.parentId === id));
    const walk = (t: ThreadRow, depth: number, last: boolean, parent = ''): ReactNode => {
      const kids = childrenOf(t.id);
      const open = kids.length > 0 && !collapsed.has(t.id);
      return renderThread(pid, t, editable, {
        depth,
        last,
        group: `${pid}/${parent}`,
        childCount: kids.length,
        children: open ? <ul className="th-children">{kids.map((k, i) => walk(k, depth + 1, i === kids.length - 1, t.id))}</ul> : undefined,
      });
    };
    const roots = visible.filter((t) => !t.parentId || !ids.has(t.parentId));
    return roots.map((t, i) => walk(t, 0, i === roots.length - 1));
  };

  const renderThread = (
    pid: string,
    t: ThreadRow,
    editable: boolean,
    tree: { depth: number; last: boolean; group: string; childCount: number; children?: ReactNode },
  ) => {
    const { depth, last, group, childCount, children } = tree;
    const child = depth > 0;
    const busy = props.busyThreads.has(t.id);
    const background = props.backgroundThreads.get(t.id);
    const pending = props.pendingByThread[t.id] ?? 0;
    const errored = props.erroredThreads.has(t.id);
    const unread = props.unreadThreads.has(t.id);
    const selected = pid === projectId && t.id === threadId;
    return (
      <li
        key={t.id}
        className={`th-item${threadMenu === t.id ? ' menu-open' : ''}${child ? ' tree-child' : ''}${last ? ' tree-last' : ''}${children ? ' tree-open' : ''}${threadDrag?.id === t.id ? ' dragging' : ''}`}
        style={{ '--d': depth } as CSSProperties}
        draggable={editing?.id !== t.id}
        onDragStart={(e) => {
          // 親のスレッドやプロジェクトのドラッグにしない
          e.stopPropagation();
          setThreadDrag({ id: t.id, group });
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', t.title);
        }}
        onDragOver={(e) => {
          // 仲間でなければ上へ伝える（子の上に来たときは、その親の行が受け取る）
          if (threadDrag?.group !== group) return;
          e.preventDefault();
          e.stopPropagation();
          const rect = e.currentTarget.getBoundingClientRect();
          const after = e.clientY > rect.top + rect.height / 2;
          if (threadDrop?.id !== t.id || threadDrop.after !== after) setThreadDrop({ id: t.id, after });
        }}
        onDrop={(e) => {
          if (threadDrag?.group !== group) return;
          e.preventDefault();
          e.stopPropagation();
          if (threadDrop && threadDrop.id !== threadDrag.id) props.onMoveThread(pid, threadDrag.id, threadDrop.id, threadDrop.after);
          endThreadDrag();
        }}
        onDragEnd={endThreadDrag}
      >
        {threadDrag && threadDrop?.id === t.id && threadDrag.id !== t.id && (
          <span className={`drop-line${threadDrop.after ? ' after' : ''}`} />
        )}
        {editing?.id === t.id ? (
          <div className={`th th-edit${selected ? ' sel' : ''}`}>
            <span className="st">
              <StatusMark busy={busy} pending={pending} asking={props.askingThreads.has(t.id)} background={background} unread={unread} errored={errored} branch={!!t.branch} child={child} />
            </span>
            <input
              value={editing.value}
              onChange={(e) => setEditing({ projectId: pid, id: t.id, value: e.target.value })}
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
            className={`th${selected ? ' sel' : ''}${unread ? ' unread' : ''}`}
            onClick={() => props.onSelectThread(pid, t.id)}
            onContextMenu={(e) => {
              if (!editable) return;
              e.preventDefault();
              setThreadMenu(t.id);
            }}
            aria-current={selected ? 'true' : undefined}
          >
            <span className={`st${errored && !busy && !background && pending === 0 ? ' err' : ''}`}>
              <StatusMark busy={busy} pending={pending} asking={props.askingThreads.has(t.id)} background={background} unread={unread} errored={errored} branch={!!t.branch} child={child} />
            </span>
            <span className="ti">
              <span className="ti-text">{t.title}</span>
            </span>
            {pending > 0 ? (
              <span className="tag wait">{props.askingThreads.has(t.id) ? '回答待ち' : '許可待ち'}</span>
            ) : errored && !busy && !background ? (
              <span className="tag err">エラー</span>
            ) : busy ? (
              <span className="meta">返答中</span>
            ) : background ? (
              <span className="meta">{background === 'agent' ? '依頼中' : '実行中'}</span>
            ) : (
              <span className="meta">{relativeTime(t.updatedAt ?? t.createdAt)}</span>
            )}
            {t.now && !props.compact && <span className="now">{t.now}</span>}
          </button>
        )}
        {editable && editing?.id !== t.id && (
          <button
            type="button"
            className="th-more"
            onClick={() => setThreadMenu((m) => (m === t.id ? undefined : t.id))}
            aria-haspopup="menu"
            aria-expanded={threadMenu === t.id}
            aria-label={`${t.title} のメニュー`}
            title="スレッドの操作"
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
                setEditing({ projectId: pid, id: t.id, value: t.title });
              }}
            >
              <Pencil className="s" />
              名前を変更
            </button>

            {props.onSplitThread && !t.branch && (
              <button
                type="button"
                role="menuitem"
                disabled={busy}
                onClick={() => {
                  setThreadMenu(undefined);
                  props.onSplitThread?.(pid, t.id);
                }}
              >
                <GitBranch className="s" />
                {isFixed(pid) ? 'プロジェクトに変更' : 'ブランチを分ける'}
              </button>
            )}
            {props.onSetParent && !isFixed(pid) && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setThreadMenu(undefined);
                  props.onSetParent?.(pid, t.id);
                }}
              >
                <GitFork className="s" />
                親スレッドを設定
              </button>
            )}
            {props.onArchiveThread && (
              <button
                type="button"
                role="menuitem"
                disabled={busy}
                onClick={() => {
                  setThreadMenu(undefined);
                  props.onArchiveThread?.(pid, t.id);
                }}
              >
                <Archive className="s" />
                アーカイブ
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              className="danger"
              disabled={busy}
              onClick={() => {
                setThreadMenu(undefined);
                props.onDeleteThread(pid, t.id);
              }}
            >
              <Trash2 className="s" />
              削除
            </button>
          </div>
        )}
        {/* 子スレッドの開閉の矢印は、スレッドの丸の前に置く */}
        {childCount > 0 && (
          <button
            type="button"
            className="th-twisty"
            onClick={() => toggleCollapsed(t.id)}
            aria-expanded={!collapsed.has(t.id)}
            title={collapsed.has(t.id) ? `子スレッドを表示（${childCount}）` : '子スレッドを畳む'}
            aria-label={collapsed.has(t.id) ? '子スレッドを表示' : '子スレッドを畳む'}
          >
            {collapsed.has(t.id) ? <ChevronRight className="s" /> : <ChevronDown className="s" />}
          </button>
        )}
        {children}
      </li>
    );
  };

  const renderProject = (p: ProjectListing) => {
    const isTask = p.kind === 'task';
    const fixed = p.kind === 'inbox' || isTask;
    const available = !!p.path;
    const open = available && expanded.has(p.id);
    const list = threadsByProject[p.id];
    const editable = available && props.canEdit(p.id);
    const Icon = p.kind === 'inbox' ? Lightbulb : isTask ? SquareCheck : open ? FolderOpen : Folder;
    const dropClass = dropTarget?.id === p.id ? (dropTarget.after ? ' drop-after' : ' drop-before') : '';
    return (
      <li
        key={p.id}
        className={`proj-node${p.id === projectId ? ' active' : ''}${dragging === p.id ? ' dragging' : ''}${dropClass}`}
        draggable={!fixed}
        onDragStart={(e) => {
          if (fixed) return;
          setDragging(p.id);
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', p.id);
        }}
        onDragOver={(e) => {
          // スレッドを、並べ替えられない場所へ動かしている
          if (threadDrop) setThreadDrop(undefined);
          if (!dragging || fixed) return;
          e.preventDefault();
          const rect = e.currentTarget.getBoundingClientRect();
          // 行の下半分なら後ろへ、上半分なら前へ
          setDropTarget({ id: p.id, after: e.clientY > rect.top + Math.min(rect.height, 32) / 2 });
        }}
        onDrop={(e) => {
          e.preventDefault();
          drop();
          setDragging(undefined);
          setDropTarget(undefined);
        }}
        onDragEnd={() => {
          setDragging(undefined);
          setDropTarget(undefined);
        }}
      >
        <div className="proj-row">
          <button
            type="button"
            className="proj-toggle"
            onClick={() => (available ? props.onToggleProject(p.id) : props.onAddProject(p))}
            aria-expanded={available ? open : undefined}
            title={
              available
                ? isTask
                  ? '単発や繰り返しの作業（この端末だけに保存）'
                  : (p.summary ?? p.repoUrl ?? p.name)
                : props.serverMode
                  ? 'サーバーにありません（押して取り込む）'
                  : p.pathMissing
                  ? 'フォルダが見つかりません（名前を変えた・移したなら、押して新しい場所を選ぶ）'
                  : 'この端末にフォルダがありません（押して、このリポジトリのフォルダを選ぶ）'
            }
          >
            <Icon className="s" />
            <span className="proj-name">{p.kind === 'inbox' ? 'アイデア' : p.name}</span>
            {/* 開閉の矢印は名前の後ろに置く */}
            {available && (open ? <ChevronDown className="s chev" /> : <ChevronRight className="s chev" />)}
            {!available && <span className="muted">{p.pathMissing ? 'フォルダが見つかりません' : props.serverMode ? 'サーバーにない' : 'この端末にない'}</span>}
          </button>
          {available && (
            <button
              type="button"
              className="proj-add"
              onClick={() => props.onNewThread(p.id)}
              disabled={!editable}
              title="新しいスレッド"
              aria-label={`${p.kind === 'inbox' ? 'アイデア' : p.name} に新しいスレッド`}
            >
              <Plus className="s" />
            </button>
          )}
        </div>
        {open && (
          <ul className="threads">
            {!list && <li className="empty-note">読み込み中</li>}
            {list && renderTree(p.id, list, editable, fixed)}
            {list && !list.some((t) => t.status !== 'closed') && <li className="empty-note">スレッドなし</li>}
          </ul>
        )}
      </li>
    );
  };

  return (
    <nav className="side" aria-label="アイデア・タスク・プロジェクト">
      <div className="tree-scroll">
        {/* アイデア：プロジェクトになる前の相談。タスク：この端末だけの作業。育ったら「プロジェクトに変更」で下のプロジェクトへ移る */}
        {(inbox || tasks) && (
          <ul className="tree tree-ideas">
            {inbox && renderProject(inbox)}
            {tasks && renderProject(tasks)}
          </ul>
        )}
        <div className="side-head">
          <span className="side-label">プロジェクト</span>
          <button type="button" className="icon-btn" onClick={() => props.onAddProject()} title={props.serverMode ? 'プロジェクトを追加' : 'フォルダを追加'} aria-label={props.serverMode ? 'プロジェクトを追加' : 'フォルダを追加'}>
            <FolderPlus />
          </button>
        </div>
        <ul className="tree">
          {others.map(renderProject)}
          {others.length === 0 && <li className="empty-note">フォルダを追加すると、ここに並びます</li>}
        </ul>
      </div>
      {props.footer}
    </nav>
  );
}
