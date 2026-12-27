/** タスクを始める：名前と、作業するフォルダを決める */
import { FolderOpen, SquareCheck } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { FolderInfo } from '../client.ts';

/** 新しいフォルダの名前として使えるか（エンジン側でも確認する） */
export function taskNameProblem(name: string): string | undefined {
  if (/[<>:"/\\|?*]/.test(name)) return '\\ / : * ? " < > | は使用不可';
  if (/^\.|\.$/.test(name)) return '. で始まる・終わる名前は使用不可';
  return undefined;
}

export interface NewTaskDialogProps {
  /** 新しいフォルダを作る場所 */
  tasksDir?: string;
  /** フォルダを選ぶ画面。使えない環境（サーバーモード）では undefined */
  pickFolder?(purpose: 'task'): Promise<FolderInfo | undefined>;
  onSubmit(options: { name: string; folder?: string }): Promise<void>;
  onCancel(): void;
}

export function NewTaskDialog({ tasksDir, pickFolder, onSubmit, onCancel }: NewTaskDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const [existing, setExisting] = useState(false);
  const [name, setName] = useState('');
  /** 自分で書いた名前は、フォルダを選んでも変えない */
  const [typed, setTyped] = useState(false);
  const [folder, setFolder] = useState<FolderInfo>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);

  const problem = existing ? undefined : taskNameProblem(name.trim());
  const canSubmit = !working && !!name.trim() && !problem && (!existing || !!folder);
  const sep = tasksDir?.includes('\\') ? '\\' : '/';
  const fail = (err: unknown) => setError(err instanceof Error ? err.message : String(err));

  const pick = async () => {
    setError(undefined);
    try {
      const picked = await pickFolder?.('task');
      if (!picked) return;
      setFolder(picked);
      if (!typed || !name.trim()) setName(picked.name);
    } catch (err) {
      fail(err);
    }
  };

  const submit = async () => {
    setWorking(true);
    setError(undefined);
    try {
      await onSubmit({ name: name.trim(), ...(existing ? { folder: folder!.path } : {}) });
    } catch (err) {
      fail(err);
      setWorking(false);
    }
  };

  return (
    <dialog
      ref={ref}
      className="dlg new-project"
      aria-labelledby="new-task-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!working) onCancel();
      }}
    >
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          if (canSubmit) void submit();
        }}
      >
        <div className="dlg-top">
          <div className="dlg-ic">
            <SquareCheck />
          </div>
          <div>
            <h2 id="new-task-title">新しいタスク</h2>
            <p>単発や繰り返しの作業に使います。会話はこの端末だけに保存します。</p>
          </div>
        </div>
        {pickFolder && (
          <div className="seg new-project-kind" role="radiogroup" aria-label="作業フォルダ">
            {[false, true].map((k) => (
              <button key={String(k)} type="button" role="radio" aria-checked={existing === k} className={existing === k ? 'on' : ''} onClick={() => setExisting(k)} disabled={working}>
                {k ? '既存のフォルダを使用' : '新しいフォルダを作成'}
              </button>
            ))}
          </div>
        )}
        {existing && (
          <div className="field">
            作業フォルダ
            <div className="folder-pick">
              <span className="mono" title={folder?.path}>
                {folder?.path ?? '未選択'}
              </span>
              <button type="button" className="btn" onClick={() => void pick()} disabled={working}>
                <FolderOpen className="s" />
                選択
              </button>
            </div>
          </div>
        )}
        <label className="field">
          タスク名
          <input
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setTyped(true);
            }}
            placeholder="写真の整理"
            maxLength={80}
            autoFocus
            disabled={working}
            aria-invalid={!!problem}
          />
          {problem && <span className="field-error">{problem}</span>}
        </label>
        {!existing && tasksDir && (
          <div className="field">
            作成先
            <div className="folder-pick">
              <span className="mono">
                {tasksDir}
                {sep}
                {name.trim() || '…'}
              </span>
            </div>
          </div>
        )}
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <div className="dlg-foot">
          <button type="button" className="btn lg" onClick={onCancel} disabled={working}>
            キャンセル
          </button>
          <button type="submit" className="btn lg primary" disabled={!canSubmit}>
            {working && <span className="spin" />}
            作成
          </button>
        </div>
      </form>
    </dialog>
  );
}
