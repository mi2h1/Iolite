import { useCallback, useEffect, useState } from 'react';
import type { FileChange, IoliteClient } from '../client.ts';
import { parseDiff } from '../diff.ts';

const STATUS_LABEL: Record<FileChange['status'], { mark: string; title: string }> = {
  modified: { mark: 'M', title: '変更' },
  added: { mark: 'A', title: '追加' },
  untracked: { mark: 'U', title: '新しいファイル' },
  deleted: { mark: 'D', title: '削除' },
  renamed: { mark: 'R', title: '名前の変更' },
  conflicted: { mark: '!', title: '衝突' },
};

export interface DiffPanelProps {
  client: IoliteClient;
  projectId: string;
  /** このスレッドの作業場所で見る（なければプロジェクトのルート） */
  threadId?: string;
  /** これが変わると一覧を読み直す（返答が終わったときなど） */
  refreshKey: number;
}

export function DiffPanel({ client, projectId, threadId, refreshKey }: DiffPanelProps) {
  const [changes, setChanges] = useState<FileChange[]>([]);
  const [selected, setSelected] = useState<string>();
  /** 読み込んだ差分と、それがどのファイルのものか */
  const [diff, setDiff] = useState<{ path: string; text: string }>();
  const [error, setError] = useState<string>();
  const [working, setWorking] = useState(false);
  const [loaded, setLoaded] = useState(false);
  /** 手動の再読み込み・取り込み・戻すのあとに増やす */
  const [localKey, setLocalKey] = useState(0);
  const reload = useCallback(() => setLocalKey((n) => n + 1), []);

  useEffect(() => {
    let cancelled = false;
    client
      .listChanges(projectId, threadId)
      .then((list) => {
        if (cancelled) return;
        setLoaded(true);
        setChanges(list);
        setError(undefined);
        setSelected((current) => (current && list.some((c) => c.path === current) ? current : list[0]?.path));
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [client, projectId, threadId, refreshKey, localKey]);

  useEffect(() => {
    if (!selected) return;
    let cancelled = false;
    client
      .fileDiff(projectId, selected, threadId)
      .then((d) => {
        if (!cancelled) setDiff({ path: selected, text: d });
      })
      .catch((err: Error) => setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [client, projectId, threadId, selected, changes]);

  const act = async (kind: 'accept' | 'revert') => {
    if (!selected) return;
    if (kind === 'revert' && !window.confirm(`「${selected}」の変更を捨てて、最後のコミットの状態に戻します。元には戻せません。よろしいですか？`)) {
      return;
    }
    setWorking(true);
    try {
      if (kind === 'accept') await client.acceptChange(projectId, selected, threadId);
      else await client.revertChange(projectId, selected, threadId);
      reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setWorking(false);
    }
  };

  const current = changes.find((c) => c.path === selected);
  const diffLoading = !!selected && diff?.path !== selected;
  const lines = diffLoading ? [] : parseDiff(diff?.text ?? '');

  return (
    <div className="diff-panel">
      <div className="panel-toolbar">
        <span className="muted">{!loaded ? '読み込み中…' : changes.length > 0 ? `${changes.length} 件の変更` : '変更はありません'}</span>
        <span className="spacer" />
        <button type="button" className="small" onClick={reload}>
          再読み込み
        </button>
      </div>
      {error && <div className="notice error panel-error">{error}</div>}

      {changes.length > 0 && (
        <ul className="change-list" aria-label="変更されたファイル">
          {changes.map((c) => {
            const label = STATUS_LABEL[c.status];
            return (
              <li key={c.path}>
                <button
                  type="button"
                  className={`change-item${c.path === selected ? ' selected' : ''}`}
                  onClick={() => setSelected(c.path)}
                >
                  <span className={`change-mark ${c.status}`} title={label.title}>
                    {label.mark}
                  </span>
                  <span className="change-path">{c.from ? `${c.from} → ${c.path}` : c.path}</span>
                  {c.staged && <span className="chip">取り込み済み</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {current && (
        <>
          <div className="panel-toolbar">
            <strong className="change-path">{current.path}</strong>
            <span className="spacer" />
            <button type="button" className="small primary" disabled={working || current.staged} onClick={() => void act('accept')}>
              取り込み
            </button>
            <button type="button" className="small danger" disabled={working} onClick={() => void act('revert')}>
              戻す
            </button>
          </div>
          <div className="diff-view" role="table" aria-label={`${current.path} の差分`}>
            {lines.length === 0 && <div className="muted diff-empty">{diffLoading ? '読み込み中…' : '差分はありません'}</div>}
            {lines.map((l, i) =>
              l.kind === 'hunk' || l.kind === 'note' ? (
                <div key={i} className={`diff-line ${l.kind}`}>
                  {l.text}
                </div>
              ) : (
                <div key={i} className={`diff-line ${l.kind}`} role="row">
                  <span className="diff-no">{l.oldNo ?? ''}</span>
                  <span className="diff-no">{l.newNo ?? ''}</span>
                  <span className="diff-sign">{l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ' '}</span>
                  <span className="diff-text">{l.text}</span>
                </div>
              ),
            )}
          </div>
        </>
      )}
    </div>
  );
}
