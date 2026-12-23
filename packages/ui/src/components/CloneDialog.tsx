import { FolderPlus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

export interface CloneDialogProps {
  /** 一覧にあってサーバーにまだないプロジェクトなら、その URL */
  initialUrl?: string;
  onSubmit(url: string): Promise<void>;
  onClose(): void;
}

/** サーバーにリポジトリを clone して、プロジェクトに追加する（サーバーモード） */
export function CloneDialog({ initialUrl = '', onSubmit, onClose }: CloneDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const [url, setUrl] = useState(initialUrl);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);

  const submit = async () => {
    setWorking(true);
    setError(undefined);
    try {
      await onSubmit(url.trim());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setWorking(false);
    }
  };

  return (
    <dialog
      ref={ref}
      className="dlg"
      aria-labelledby="clone-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!working) onClose();
      }}
    >
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          if (url.trim() && !working) void submit();
        }}
      >
        <div className="dlg-top">
          <div className="dlg-ic">
            <FolderPlus />
          </div>
          <div>
            <h2 id="clone-title">プロジェクトを追加</h2>
            <p>リポジトリをサーバーに取り込みます。</p>
          </div>
        </div>
        <label className="field">
          リポジトリの URL
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://github.com/owner/repo"
            disabled={working}
            spellCheck={false}
            autoFocus
          />
        </label>
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <div className="dlg-foot">
          <button type="button" className="btn lg" onClick={onClose} disabled={working}>
            キャンセル
          </button>
          <button type="submit" className="btn lg primary" disabled={!url.trim() || working}>
            {working && <span className="spin" />}
            {working ? '取り込み中' : '追加'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
