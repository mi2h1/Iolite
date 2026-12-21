import { useEffect, useRef, useState } from 'react';

/** GitHub のリポジトリ名として使える名前か（エンジン側でも同じ確認をする） */
function nameProblem(name: string): string | undefined {
  if (!name) return undefined;
  if (!/^[A-Za-z0-9._-]+$/.test(name)) return '英数字と . _ - だけが使えます';
  if (name.startsWith('.')) return '. で始まる名前は使えません';
  return undefined;
}

export interface NewProjectDialogProps {
  threadTitle: string;
  working: boolean;
  onSubmit(options: { name: string; github: boolean }): void;
  onCancel(): void;
}

/** 受付箱のスレッドから新しいプロジェクトを作るときの入力 */
export function NewProjectDialog({ threadTitle, working, onSubmit, onCancel }: NewProjectDialogProps) {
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

  return (
    <dialog ref={ref} className="dialog" onCancel={(e) => {
      e.preventDefault();
      if (!working) onCancel();
    }}>
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          if (canSubmit) onSubmit({ name, github });
        }}
      >
        <h2>新しいプロジェクトを作る</h2>
        <p className="muted">
          受付箱のスレッド「{threadTitle}」から、新しいリポジトリを作ります。スレッドはそのままプロジェクトへ移り、作業場所（ブランチ）を付けて実装に入ります。
        </p>
        <label className="field">
          <span>プロジェクト名（リポジトリ名）</span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value.trim())}
            placeholder="例：color-swatch"
            autoFocus
            disabled={working}
            aria-invalid={!!problem}
          />
          {problem && <span className="field-error">{problem}</span>}
        </label>
        <label className="check">
          <input type="checkbox" checked={github} onChange={(e) => setGithub(e.target.checked)} disabled={working} />
          GitHub にも非公開リポジトリとして作り、push する
        </label>
        <div className="dialog-actions">
          <button type="button" onClick={onCancel} disabled={working}>
            やめる
          </button>
          <button type="submit" className="primary" disabled={!canSubmit}>
            {working ? '作成中…' : '作成して実装を始める'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
