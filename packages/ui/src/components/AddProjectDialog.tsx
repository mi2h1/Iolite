/** 選んだフォルダをプロジェクトに追加するとき、Iolite のフォルダに写すか、いまの場所のまま使うかを決める */
import { FolderPlus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

export interface AddProjectDialogProps {
  name: string;
  folder: string;
  /** 写す先（Iolite のフォルダの projects） */
  projects: string;
  onSubmit(copy: boolean): Promise<void>;
  onClose(): void;
}

export function AddProjectDialog({ name, folder, projects, onSubmit, onClose }: AddProjectDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const [copy, setCopy] = useState(true);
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
      await onSubmit(copy);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setWorking(false);
    }
  };

  return (
    <dialog
      ref={ref}
      className="dlg"
      aria-labelledby="add-project-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!working) onClose();
      }}
    >
      <div className="dlg-top">
        <div className="dlg-ic">
          <FolderPlus />
        </div>
        <div>
          <h2 id="add-project-title">「{name}」を追加</h2>
          <p className="mono">{folder}</p>
        </div>
      </div>
      <PlaceChoice copy={copy} projects={projects} disabled={working} onChange={setCopy} />
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      <div className="dlg-foot">
        <button type="button" className="btn lg" onClick={onClose} disabled={working}>
          キャンセル
        </button>
        <button type="button" className="btn lg primary" onClick={() => void submit()} disabled={working}>
          {working && <span className="spin" />}
          {working && copy ? 'コピー中' : '追加'}
        </button>
      </div>
    </dialog>
  );
}

export function PlaceChoice({ copy, projects, disabled, onChange }: { copy: boolean; projects: string; disabled?: boolean; onChange(copy: boolean): void }) {
  return (
    <div className="folder-modes" role="radiogroup" aria-label="プロジェクトの場所">
      <label className="check">
        <input type="radio" name="project-place" checked={copy} onChange={() => onChange(true)} disabled={disabled} />
        <span>
          Iolite のフォルダにコピーして使用
          <small>{projects}（コミットしていない変更や .env も含めてコピーし、元のフォルダは残します）</small>
        </span>
      </label>
      <label className="check">
        <input type="radio" name="project-place" checked={!copy} onChange={() => onChange(false)} disabled={disabled} />
        いまの場所のまま使用
      </label>
    </div>
  );
}
