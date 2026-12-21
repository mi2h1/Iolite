/**
 * スレッドの作業フォルダを選ぶ画面。プロジェクトのフォルダと、同じリポジトリのほかの worktree を並べる。
 * 変えると、いまのセッションは要約を書いて閉じ、次の送信から新しいフォルダで動く。
 */
import { Folder } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ThreadFolderOption } from '../client.ts';

export interface FolderDialogProps {
  threadTitle: string;
  /** いまの作業フォルダ（プロジェクトのフォルダなら undefined） */
  current?: string;
  load(): Promise<ThreadFolderOption[]>;
  onSubmit(folder: ThreadFolderOption): void;
  onCancel(): void;
  working: boolean;
}

const same = (a: string, b: string) => a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase();

export function FolderDialog({ threadTitle, current, load, onSubmit, onCancel, working }: FolderDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const [list, setList] = useState<ThreadFolderOption[]>();
  const [error, setError] = useState<string>();
  const [picked, setPicked] = useState<string>();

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

  const isCurrent = (f: ThreadFolderOption) => (current ? same(f.path, current) : f.root);
  const selected = picked ?? list?.find(isCurrent)?.path;
  const choice = list?.find((f) => f.path === selected);

  return (
    <dialog
      ref={ref}
      className="dlg"
      aria-labelledby="folder-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!working) onCancel();
      }}
    >
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          if (choice && !working) onSubmit(choice);
        }}
      >
        <div className="dlg-top">
          <div className="dlg-ic">
            <Folder />
          </div>
          <div>
            <h2 id="folder-title">作業フォルダを変更</h2>
            <p>このスレッドが作業するフォルダを、同じリポジトリの worktree から選びます。変えると、いまのセッションは要約を書いて閉じ、次の送信から新しいフォルダで動きます。</p>
          </div>
        </div>
        <dl className="target">
          <dt>スレッド</dt>
          <dd title={threadTitle}>{threadTitle}</dd>
        </dl>
        <div className="branch-list" role="listbox" aria-label="作業フォルダ">
          {!list && !error && (
            <div className="import-empty">
              <span className="spin" /> 読み込み中
            </div>
          )}
          {list?.map((f) => (
            <button
              key={f.path}
              type="button"
              role="option"
              aria-selected={f.path === selected}
              className={`branch-item${f.path === selected ? ' on' : ''}`}
              onClick={() => setPicked(f.path)}
              onDoubleClick={() => !working && !isCurrent(f) && onSubmit(f)}
              title={f.path}
            >
              <Folder className="s" />
              <span>{f.name}</span>
              <small>{f.branch ?? 'ブランチなし'}</small>
              {f.root && <small>プロジェクト</small>}
              {isCurrent(f) && <small>いまの作業フォルダ</small>}
            </button>
          ))}
        </div>
        <p className="muted-note">新しい作業フォルダは、git worktree で作るとここに出ます（Claude に頼んでも作れます）。</p>
        {error && <p className="field-error">{error}</p>}
        <div className="dlg-foot">
          <button type="button" className="btn lg" onClick={onCancel} disabled={working}>
            キャンセル
          </button>
          <button type="submit" className="btn lg primary" disabled={!choice || working || isCurrent(choice)}>
            {working && <span className="spin" />}
            変更
          </button>
        </div>
      </form>
    </dialog>
  );
}
