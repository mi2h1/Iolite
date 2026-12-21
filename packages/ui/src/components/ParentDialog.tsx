/**
 * スレッドの親を選ぶ画面。同じプロジェクトのスレッドから選ぶ（自分と自分の子孫は選べない）。
 * 親子は引き継ぎに書かれ、仕様の変更を親から子へ（子から親へ）伝え合うのに使う。
 */
import type { ThreadRow } from '@iolite/engine';
import { GitFork } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

export interface ParentDialogProps {
  thread: ThreadRow;
  /** 同じプロジェクトのスレッド */
  threads: ThreadRow[];
  working: boolean;
  onSubmit(parentId: string | undefined): void;
  onCancel(): void;
}

/** 自分と、自分の子孫の ID（親にすると輪になるもの） */
function descendants(id: string, threads: ThreadRow[]): Set<string> {
  const out = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const t of threads) {
      if (t.parentId && out.has(t.parentId) && !out.has(t.id)) {
        out.add(t.id);
        grew = true;
      }
    }
  }
  return out;
}

export function ParentDialog({ thread, threads, working, onSubmit, onCancel }: ParentDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const [picked, setPicked] = useState<string | undefined>(thread.parentId);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);

  const blocked = descendants(thread.id, threads);
  const candidates = threads.filter((t) => !blocked.has(t.id) && t.status !== 'closed');
  const changed = picked !== thread.parentId;

  return (
    <dialog
      ref={ref}
      className="dlg"
      aria-labelledby="parent-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!working) onCancel();
      }}
    >
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          if (changed && !working) onSubmit(picked);
        }}
      >
        <div className="dlg-top">
          <div className="dlg-ic">
            <GitFork />
          </div>
          <div>
            <h2 id="parent-title">親スレッドを設定</h2>
            <p>
              全体を見ているスレッドを親にします。仕様や方針が変わったとき、親から子へ（子から親へ）伝えて足並みをそろえます。
            </p>
          </div>
        </div>
        <dl className="target">
          <dt>スレッド</dt>
          <dd title={thread.title}>{thread.title}</dd>
        </dl>
        <div className="branch-list" role="listbox" aria-label="親スレッド">
          <button
            type="button"
            role="option"
            aria-selected={picked === undefined}
            className={`branch-item${picked === undefined ? ' on' : ''}`}
            onClick={() => setPicked(undefined)}
          >
            <span>親なし</span>
          </button>
          {candidates.map((t) => (
            <button
              key={t.id}
              type="button"
              role="option"
              aria-selected={picked === t.id}
              className={`branch-item${picked === t.id ? ' on' : ''}`}
              onClick={() => setPicked(t.id)}
              onDoubleClick={() => !working && t.id !== thread.parentId && onSubmit(t.id)}
            >
              <span>{t.title}</span>
              {t.id === thread.parentId && <small>いまの親</small>}
            </button>
          ))}
        </div>
        <div className="dlg-foot">
          <button type="button" className="btn lg" onClick={onCancel} disabled={working}>
            キャンセル
          </button>
          <button type="submit" className="btn lg primary" disabled={!changed || working}>
            {working && <span className="spin" />}
            変更
          </button>
        </div>
      </form>
    </dialog>
  );
}
