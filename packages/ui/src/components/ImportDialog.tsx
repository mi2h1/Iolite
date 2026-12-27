/**
 * Claude（デスクトップアプリなど）からのインポート。
 * この端末のセッションを作業フォルダごとに並べ、選んだものを Iolite のスレッドとして取り込む。
 * 取り込んだスレッドは、最初の送信で元のセッションを続きから開き、要約を書いてから要約で続ける。
 */
import { Download, FolderPlus, GitBranch } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ClaudeImportGroup, IoliteClient } from '../client.ts';
import { isInFolder, relativeTime } from '../format.ts';
import { PlaceChoice } from './AddProjectDialog.tsx';
import { AgentIcon } from './AgentIcon.tsx';

type ImportApi = NonNullable<IoliteClient['claudeImport']>;

export interface ImportDialogProps {
  api: ImportApi;
  /** Iolite のフォルダ（分からなければ、いまの場所のまま使う） */
  ioliteFolder?: { base: string; projects: string };
  /** 取り込みが終わった（取り込んだプロジェクトの ID） */
  onDone(projectIds: string[]): void;
  onCancel(): void;
}

const folderName = (cwd: string) => cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? cwd;

export function ImportDialog({ api, ioliteFolder, onDone, onCancel }: ImportDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const [groups, setGroups] = useState<ClaudeImportGroup[]>();
  const [error, setError] = useState<string>();
  /** 選んだセッションの ID */
  const [picked, setPicked] = useState<Set<string>>(new Set());
  /** メモリーを写すフォルダ（cwd） */
  const [memory, setMemory] = useState<Set<string>>(new Set());
  const [working, setWorking] = useState(false);
  /** 取り込んだら、状況を整理させる最初の1通を送る */
  const [orient, setOrient] = useState(true);
  const [adding, setAdding] = useState<string>();
  /** プロジェクトに追加するとき、Iolite のフォルダに写す */
  const [copy, setCopy] = useState(true);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);

  useEffect(() => {
    let alive = true;
    api
      .list()
      .then((list) => {
        if (!alive) return;
        setGroups(list);
        // メモリーは、まだ取り込んでいないものを最初から選んでおく
        setMemory(new Set(list.filter((g) => g.hasMemory && !g.memoryImported).map((g) => g.cwd)));
      })
      .catch((err: unknown) => alive && setError(err instanceof Error ? err.message : String(err)));
    return () => {
      alive = false;
    };
  }, [api]);

  const toggle = <T,>(set: Set<T>, value: T) => {
    const next = new Set(set);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    return next;
  };

  const addFolder = async (cwd: string) => {
    setAdding(cwd);
    setError(undefined);
    try {
      const listing = await api.addFolder(cwd, !!ioliteFolder && copy);
      setGroups((gs) => gs?.map((g) => (g.cwd === cwd ? { ...g, projectId: listing.id, projectName: listing.name } : g)));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAdding(undefined);
    }
  };

  /** 取り込む対象（プロジェクトになっているフォルダだけ） */
  const jobs = (groups ?? [])
    .filter((g) => g.projectId)
    .map((g) => ({
      group: g,
      ids: g.sessions.filter((s) => picked.has(s.sessionId) && !s.imported).map((s) => s.sessionId),
      memory: g.hasMemory && memory.has(g.cwd),
    }))
    .filter((j) => j.ids.length > 0 || j.memory);
  const count = jobs.reduce((n, j) => n + j.ids.length, 0);

  const run = async () => {
    setWorking(true);
    setError(undefined);
    try {
      for (const j of jobs) await api.run(j.group.projectId!, j.ids, j.memory, orient);
      onDone(jobs.map((j) => j.group.projectId!));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setWorking(false);
    }
  };

  return (
    <dialog
      ref={ref}
      className="dlg wide"
      aria-labelledby="import-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!working) onCancel();
      }}
    >
      <div className="dlg-top">
        <div className="dlg-ic">
          <Download />
        </div>
        <div>
          <h2 id="import-title">Claude からインポート</h2>
          <p>
            デスクトップアプリなどのセッションを、スレッドとして取り込みます。最初の送信で元の会話の続きから始め、要約を書いてから
            Iolite の形で続けます。セッションが最後に作業していたブランチも引き継ぎます。
          </p>
        </div>
      </div>

      {ioliteFolder && groups?.some((g) => !g.projectId && !isInFolder(ioliteFolder.base, g.cwd)) && (
        <div className="import-place">
          <small>プロジェクトに追加するフォルダの扱い</small>
          <PlaceChoice copy={copy} projects={ioliteFolder.projects} disabled={!!adding || working} onChange={setCopy} />
        </div>
      )}

      <div className="import-list">
        {!groups && !error && (
          <div className="import-empty">
            <span className="spin" /> セッションを読み込み中
          </div>
        )}
        {groups?.length === 0 && <div className="import-empty">取り込めるセッションはありません</div>}
        {groups?.map((g) => (
          <section key={g.cwd} className="import-group">
            <header>
              <AgentIcon />
              <b>{g.projectName ?? folderName(g.cwd)}</b>
              <span className="import-path" title={g.cwd}>
                {g.cwd}
              </span>
              {!g.projectId && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => void addFolder(g.cwd)}
                  disabled={!!adding || working}
                  title="このフォルダを Iolite のプロジェクトとして追加"
                >
                  {adding === g.cwd ? <span className="spin" /> : <FolderPlus className="s" />}
                  プロジェクトに追加
                </button>
              )}
            </header>
            {g.hasMemory && (
              <label className="check import-memory">
                <input
                  type="checkbox"
                  checked={memory.has(g.cwd)}
                  onChange={() => setMemory((m) => toggle(m, g.cwd))}
                  disabled={!g.projectId || working}
                />
                メモリーをプロジェクトのメモに写す{g.memoryImported ? '（取り込み済みのものを置き換え）' : ''}
              </label>
            )}
            {g.sessions.map((s) => (
              <label key={s.sessionId} className={`import-row${s.imported ? ' done' : ''}`}>
                <input
                  type="checkbox"
                  checked={s.imported || picked.has(s.sessionId)}
                  onChange={() => setPicked((p) => toggle(p, s.sessionId))}
                  disabled={!g.projectId || s.imported || working}
                />
                <span className="import-text">
                  <span className="import-title">
                    {s.title}
                    {s.branch && (
                      <span className="import-branch" title="このセッションが最後に作業していたブランチ">
                        <GitBranch className="s" />
                        {s.branch}
                      </span>
                    )}
                  </span>
                  {s.firstPrompt !== s.title && <small>{s.firstPrompt}</small>}
                </span>
                <span className="import-when">{s.imported ? '取り込み済み' : relativeTime(s.lastAt)}</span>
              </label>
            ))}
          </section>
        ))}
      </div>

      <label className="check import-orient">
        <input type="checkbox" checked={orient} onChange={(e) => setOrient(e.target.checked)} disabled={working} />
        取り込んだら状況を整理させる（最初の1通を自動で送り、そのあと要約を書かせる）
      </label>
      {error && <p className="field-error">{error}</p>}
      <div className="dlg-foot">
        <button type="button" className="btn lg" onClick={onCancel} disabled={working}>
          キャンセル
        </button>
        <button type="button" className="btn lg primary" onClick={() => void run()} disabled={jobs.length === 0 || working}>
          {working && <span className="spin" />}
          {count > 0 ? `インポート（${count}件）` : 'インポート'}
        </button>
      </div>
    </dialog>
  );
}
