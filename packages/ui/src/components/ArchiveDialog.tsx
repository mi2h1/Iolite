/**
 * アーカイブしたスレッドの一覧。開く（読める。送るとアーカイブから戻る）・戻すができる。
 */
import { Archive, ArchiveRestore } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ArchivedThread } from '../client.ts';
import { relativeTime } from '../format.ts';

export interface ArchiveDialogProps {
  load(): Promise<ArchivedThread[]>;
  onOpen(item: ArchivedThread): void;
  onRestore(item: ArchivedThread): Promise<void>;
  onClose(): void;
}

export function ArchiveDialog({ load, onOpen, onRestore, onClose }: ArchiveDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const [list, setList] = useState<ArchivedThread[]>();
  const [error, setError] = useState<string>();
  const [working, setWorking] = useState<string>();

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

  return (
    <dialog
      ref={ref}
      className="dlg"
      aria-labelledby="archive-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="dlg-top">
        <div className="dlg-ic">
          <Archive />
        </div>
        <div>
          <h2 id="archive-title">アーカイブしたスレッド</h2>
          <p>開くと読めます。送ると、アーカイブから戻って続きが始まります。</p>
        </div>
      </div>
      <div className="branch-list archive-list" role="list">
        {!list && !error && (
          <div className="import-empty">
            <span className="spin" /> 読み込み中
          </div>
        )}
        {list?.map((a) => (
          <div key={a.thread.id} className="archive-item" role="listitem">
            <button type="button" className="archive-open" onClick={() => onOpen(a)} title="開く">
              <span className="archive-title">{a.thread.title}</span>
              <small>
                {a.projectName}
                {a.thread.updatedAt ? `・${relativeTime(a.thread.updatedAt)}` : ''}
              </small>
            </button>
            <button
              type="button"
              className="btn"
              disabled={working === a.thread.id}
              onClick={() => {
                setWorking(a.thread.id);
                onRestore(a)
                  .then(() => setList((l) => l?.filter((x) => x.thread.id !== a.thread.id)))
                  .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
                  .finally(() => setWorking(undefined));
              }}
            >
              {working === a.thread.id ? <span className="spin" /> : <ArchiveRestore className="s" />}
              戻す
            </button>
          </div>
        ))}
        {list && list.length === 0 && <div className="import-empty">アーカイブしたスレッドはありません</div>}
      </div>
      {error && <p className="field-error">{error}</p>}
      <div className="dlg-foot">
        <button type="button" className="btn lg" onClick={onClose}>
          閉じる
        </button>
      </div>
    </dialog>
  );
}
