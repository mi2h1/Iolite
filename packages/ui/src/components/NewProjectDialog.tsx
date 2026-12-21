import { FolderPlus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

/** GitHub のリポジトリ名として使える名前か（エンジン側でも同じ確認をする） */
function nameProblem(name: string): string | undefined {
  if (!name) return undefined;
  if (!/^[A-Za-z0-9._-]+$/.test(name)) return '英数字と . _ - のみ使用可';
  if (name.startsWith('.')) return '. で始まる名前は使用不可';
  return undefined;
}

export interface NewProjectDialogProps {
  threadTitle: string;
  /** 作成先のフォルダ（アイデアの隣） */
  parentDir?: string;
  working: boolean;
  onSubmit(options: { name: string; github: boolean }): void;
  onCancel(): void;
}

/** アイデアのスレッドから新しいプロジェクトを作る */
export function NewProjectDialog({ threadTitle, parentDir, working, onSubmit, onCancel }: NewProjectDialogProps) {
  const [name, setName] = useState('');
  const [github, setGithub] = useState(true);
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);

  const problem = nameProblem(name);
  const canSubmit = !!name && !problem && !working;
  const sep = parentDir?.includes('\\') ? '\\' : '/';

  return (
    <dialog
      ref={ref}
      className="dlg"
      aria-labelledby="new-project-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!working) onCancel();
      }}
    >
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          if (canSubmit) onSubmit({ name, github });
        }}
      >
        <div className="dlg-top">
          <div className="dlg-ic">
            <FolderPlus />
          </div>
          <div>
            <h2 id="new-project-title">プロジェクトに変更</h2>
            <p>アイデアのスレッドから新しいリポジトリを作成し、スレッドを移して実装を開始します。</p>
          </div>
        </div>
        <dl className="target">
          <dt>スレッド</dt>
          <dd title={threadTitle}>{threadTitle}</dd>
          {parentDir && (
            <>
              <dt>作成先</dt>
              <dd title={`${parentDir}${sep}${name}`}>
                {parentDir}
                {sep}
                {name || '…'}
              </dd>
            </>
          )}
        </dl>
        <label className="field">
          プロジェクト名（リポジトリ名）
          <input
            value={name}
            onChange={(e) => setName(e.target.value.trim())}
            placeholder="color-swatch"
            autoFocus
            disabled={working}
            aria-invalid={!!problem}
          />
          {problem && <span className="field-error">{problem}</span>}
        </label>
        <label className="check">
          <input type="checkbox" checked={github} onChange={(e) => setGithub(e.target.checked)} disabled={working} />
          GitHub に非公開リポジトリを作成
        </label>
        <div className="dlg-foot">
          <button type="button" className="btn lg" onClick={onCancel} disabled={working}>
            キャンセル
          </button>
          <button type="submit" className="btn lg primary" disabled={!canSubmit}>
            {working && <span className="spin" />}
            {working ? '作成中' : '作成'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
