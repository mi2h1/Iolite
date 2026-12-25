import { FolderOpen, FolderPlus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { FolderInfo, NewProjectOptions } from '../client.ts';

/** GitHub のリポジトリ名として使える名前か（エンジン側でも同じ確認をする） */
function nameProblem(name: string): string | undefined {
  if (!name) return undefined;
  if (!/^[A-Za-z0-9._-]+$/.test(name)) return '英数字と . _ - のみ使用可';
  if (name.startsWith('.')) return '. で始まる名前は使用不可';
  return undefined;
}

/** ブランチの名前として使えるか（エンジン側でも確認する） */
export function branchProblem(name: string): string | undefined {
  if (!name) return undefined;
  if (!/^[\w./-]+$/.test(name)) return '英数字と . _ - / のみ使用可';
  if (/^[-/.]|[/.]$|\.\.|\/\/|\/\.|\.lock(\/|$)/.test(name) || name === 'HEAD') return 'この名前は使用不可';
  if (name === 'iolite' || name.startsWith('iolite/')) return 'iolite/ で始まる名前は使用不可';
  return undefined;
}

/** そのブランチを使うと何が起きるか */
export function branchNote(branch: string, folder: FolderInfo | undefined): string {
  if (!folder?.isRepo) return branch === 'main' ? '' : 'main から新しく作成';
  if (branch === folder.current) return 'フォルダのいまのブランチ';
  if (folder.branches.includes(branch)) return 'フォルダをこのブランチに切り替え';
  return `${folder.current ?? 'いまの状態'} から新しく作成`;
}

export interface NewProjectDialogProps {
  threadTitle: string;
  /** ふだんの作成先のフォルダ（アイデアの隣） */
  parentDir?: string;
  /** フォルダを選ぶ画面。使えない環境（サーバーモード）では undefined */
  pickFolder?(purpose: 'existing' | 'parent'): Promise<FolderInfo | undefined>;
  onSubmit(options: NewProjectOptions): Promise<void>;
  onCancel(): void;
}

/** アイデアのスレッドをプロジェクトにする：作業フォルダとブランチを決める */
export function NewProjectDialog({ threadTitle, parentDir, pickFolder, onSubmit, onCancel }: NewProjectDialogProps) {
  const [kind, setKind] = useState<'new' | 'existing'>('new');
  const [name, setName] = useState('');
  const [parent, setParent] = useState<string>();
  const [folder, setFolder] = useState<FolderInfo>();
  const [branch, setBranch] = useState('main');
  const [github, setGithub] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string>();
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);

  const existing = kind === 'existing';
  const target = existing ? folder : undefined;
  const base = parent ?? parentDir;
  const sep = base?.includes('\\') ? '\\' : '/';
  const needsRepo = !target?.isRepo;
  const githubProblem = existing && folder && needsRepo && github ? nameProblem(folder.name) : undefined;
  const blocked = !!target?.dirty && branch !== target.current;
  const nameError = existing ? undefined : nameProblem(name);
  const branchError = branchProblem(branch);
  const canSubmit = !working && !!branch && !branchError && !blocked && !githubProblem && (existing ? !!folder : !!name && !nameError);

  const fail = (err: unknown) => setError(err instanceof Error ? err.message : String(err));

  const pick = async (purpose: 'existing' | 'parent') => {
    setError(undefined);
    try {
      const picked = await pickFolder?.(purpose);
      if (!picked) return;
      if (purpose === 'parent') return setParent(picked.path);
      setFolder(picked);
      setBranch(picked.current ?? 'main');
    } catch (err) {
      fail(err);
    }
  };

  const changeKind = (next: 'new' | 'existing') => {
    setKind(next);
    setError(undefined);
    setBranch(next === 'existing' ? (folder?.current ?? 'main') : 'main');
  };

  const submit = async () => {
    setWorking(true);
    setError(undefined);
    try {
      await onSubmit({
        place: existing ? { kind: 'existing', folder: folder!.path } : { kind: 'new', name, ...(parent ? { parentDir: parent } : {}) },
        branch,
        github: needsRepo && github,
      });
    } catch (err) {
      fail(err);
      setWorking(false);
    }
  };

  return (
    <dialog
      ref={ref}
      className="dlg new-project"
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
          if (canSubmit) void submit();
        }}
      >
        <div className="dlg-top">
          <div className="dlg-ic">
            <FolderPlus />
          </div>
          <div>
            <h2 id="new-project-title">プロジェクトに変更</h2>
            <p>作業フォルダとブランチを決めて、アイデアのスレッドを移します。</p>
          </div>
        </div>
        <dl className="target">
          <dt>スレッド</dt>
          <dd title={threadTitle}>{threadTitle}</dd>
        </dl>

        {pickFolder && (
          <div className="seg new-project-kind" role="radiogroup" aria-label="作業フォルダ">
            {(['new', 'existing'] as const).map((k) => (
              <button key={k} type="button" role="radio" aria-checked={kind === k} className={kind === k ? 'on' : ''} onClick={() => changeKind(k)} disabled={working}>
                {k === 'new' ? '新しいフォルダを作成' : '既存のフォルダを使用'}
              </button>
            ))}
          </div>
        )}

        {existing ? (
          <div className="field">
            作業フォルダ
            <div className="folder-pick">
              <span className="mono" title={folder?.path}>
                {folder?.path ?? '未選択'}
              </span>
              <button type="button" className="btn" onClick={() => void pick('existing')} disabled={working}>
                <FolderOpen className="s" />
                選択
              </button>
            </div>
            {folder && !folder.isRepo && <span className="field-note">Git リポジトリではないため、初期化します。今あるファイルは変更もコミットもしません</span>}
          </div>
        ) : (
          <>
            <label className="field">
              フォルダ名（プロジェクト名）
              <input
                value={name}
                onChange={(e) => setName(e.target.value.trim())}
                placeholder="color-swatch"
                autoFocus
                disabled={working}
                aria-invalid={!!nameError}
              />
              {nameError && <span className="field-error">{nameError}</span>}
            </label>
            {base && (
              <div className="field">
                作成先
                <div className="folder-pick">
                  <span className="mono" title={`${base}${sep}${name}`}>
                    {base}
                    {sep}
                    {name || '…'}
                  </span>
                  {pickFolder && (
                    <button type="button" className="btn" onClick={() => void pick('parent')} disabled={working}>
                      変更
                    </button>
                  )}
                </div>
              </div>
            )}
          </>
        )}

        <label className="field">
          ブランチ名
          <input
            value={branch}
            onChange={(e) => setBranch(e.target.value.trim())}
            placeholder="main"
            list="new-project-branches"
            disabled={working}
            spellCheck={false}
            aria-invalid={!!branchError || blocked}
          />
          <datalist id="new-project-branches">{target?.branches.map((b) => <option key={b} value={b} />)}</datalist>
          {branchError ? (
            <span className="field-error">{branchError}</span>
          ) : blocked ? (
            <span className="field-error">コミットしていない変更があるため、いまのブランチ（{target?.current ?? 'なし'}）以外は使用不可</span>
          ) : (
            branch && (!existing || folder) && <span className="field-note">{branchNote(branch, target)}</span>
          )}
        </label>

        {needsRepo && (
          <label className="check">
            <input type="checkbox" checked={github} onChange={(e) => setGithub(e.target.checked)} disabled={working} />
            GitHub に非公開リポジトリを作成
          </label>
        )}
        {githubProblem && <p className="field-error">フォルダ名を GitHub のリポジトリ名にできません（{githubProblem}）</p>}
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
            {working ? '準備中' : 'プロジェクトに変更'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
