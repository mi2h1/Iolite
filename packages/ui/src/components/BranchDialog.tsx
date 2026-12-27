/**
 * スレッドの作業ブランチを選ぶ画面。手元のブランチを最近コミットした順に並べ、絞り込める。
 * 「フォルダも切り替える」を入れておくと、プロジェクトのフォルダもそのブランチにする。
 */
import { GitBranch } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

export interface BranchDialogProps {
  threadTitle: string;
  /** いまの作業ブランチ */
  workBranch?: string;
  load(): Promise<{ branches: string[]; current?: string }>;
  onSubmit(branch: string, switchFolder: boolean): void;
  onCancel(): void;
  working: boolean;
  /** フォルダのブランチをそのまま切り替える（タスク。作業ブランチを別には持たない） */
  folderOnly?: boolean;
}

export function BranchDialog({ threadTitle, workBranch, load, onSubmit, onCancel, working, folderOnly }: BranchDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const [list, setList] = useState<{ branches: string[]; current?: string }>();
  const [error, setError] = useState<string>();
  const [filter, setFilter] = useState('');
  const [picked, setPicked] = useState<string | undefined>(workBranch);
  const [switchFolder, setSwitchFolder] = useState(true);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);

  useEffect(() => {
    let alive = true;
    load()
      .then((l) => alive && setList(l))
      .catch((err: unknown) => alive && setError(err instanceof Error ? err.message : String(err)));
    return () => {
      alive = false;
    };
  }, [load]);

  const shown = (list?.branches ?? []).filter((b) => b.toLowerCase().includes(filter.trim().toLowerCase()));

  return (
    <dialog
      ref={ref}
      className="dlg"
      aria-labelledby="branch-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!working) onCancel();
      }}
    >
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          if (picked && !working) onSubmit(picked, switchFolder);
        }}
      >
        <div className="dlg-top">
          <div className="dlg-ic">
            <GitBranch />
          </div>
          <div>
            <h2 id="branch-title">作業ブランチを変更</h2>
            <p>{folderOnly ? '作業フォルダのブランチを切り替えます。コミットしていない変更があるときは切り替えません。' : 'このスレッドが作業するブランチを選びます。'}</p>
          </div>
        </div>
        <dl className="target">
          <dt>スレッド</dt>
          <dd title={threadTitle}>{threadTitle}</dd>
          <dt>フォルダのいまのブランチ</dt>
          <dd>{list?.current ?? '…'}</dd>
        </dl>
        <label className="field">
          ブランチ
          <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="絞り込み" autoFocus disabled={working} />
        </label>
        <div className="branch-list" role="listbox" aria-label="ブランチ">
          {!list && !error && (
            <div className="import-empty">
              <span className="spin" /> 読み込み中
            </div>
          )}
          {shown.map((b) => (
            <button
              key={b}
              type="button"
              role="option"
              aria-selected={b === picked}
              className={`branch-item${b === picked ? ' on' : ''}`}
              onClick={() => setPicked(b)}
              onDoubleClick={() => !working && onSubmit(b, switchFolder)}
            >
              <GitBranch className="s" />
              <span>{b}</span>
              {b === list?.current && <small>フォルダ</small>}
              {b === workBranch && !folderOnly && <small>いまの作業ブランチ</small>}
            </button>
          ))}
          {list && shown.length === 0 && <div className="import-empty">該当するブランチはありません</div>}
        </div>
        {!folderOnly && (
          <label className="check">
            <input type="checkbox" checked={switchFolder} onChange={(e) => setSwitchFolder(e.target.checked)} disabled={working} />
            フォルダもこのブランチに切り替える（コミットしていない変更があるときは切り替えない）
          </label>
        )}
        {error && <p className="field-error">{error}</p>}
        <div className="dlg-foot">
          <button type="button" className="btn lg" onClick={onCancel} disabled={working}>
            キャンセル
          </button>
          <button type="submit" className="btn lg primary" disabled={!picked || working}>
            {working && <span className="spin" />}
            変更
          </button>
        </div>
      </form>
    </dialog>
  );
}
