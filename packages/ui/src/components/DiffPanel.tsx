import { Check, RefreshCw, RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { FileChange, IoliteClient } from '../client.ts';
import { parseDiff } from '../diff.ts';
import { useConfirm } from './ConfirmDialog.tsx';

const KIND: Record<FileChange['status'], { label: string; cls: string }> = {
  modified: { label: '変更', cls: 'm' },
  added: { label: '新規', cls: 'a' },
  untracked: { label: '新規', cls: 'a' },
  deleted: { label: '削除', cls: 'd' },
  renamed: { label: '改名', cls: 'm' },
  conflicted: { label: '衝突', cls: 'd' },
};

/** フォルダの部分を薄く、名前を濃く */
function FilePath({ path }: { path: string }) {
  const i = path.lastIndexOf('/');
  return (
    <span className="path" title={path}>
      <bdi>
        {i >= 0 && <span className="dir">{path.slice(0, i + 1)}</span>}
        {path.slice(i + 1)}
      </bdi>
    </span>
  );
}

export interface DiffPanelProps {
  client: IoliteClient;
  projectId: string;
  /** このスレッドの作業場所で見る（なければプロジェクトのルート） */
  threadId?: string;
  /** これが変わると一覧を読み直す（返答が終わったときなど） */
  refreshKey: number;
  /** 変更の件数を親に知らせる（タブの数字用） */
  onCount?(n: number): void;
}

export function DiffPanel({ client, projectId, threadId, refreshKey, onCount }: DiffPanelProps) {
  const confirm = useConfirm();
  const [changes, setChanges] = useState<FileChange[]>([]);
  const [selected, setSelected] = useState<string>();
  /** 読み込んだ差分と、それがどのファイルのものか */
  const [diff, setDiff] = useState<{ path: string; text: string }>();
  const [error, setError] = useState<string>();
  const [working, setWorking] = useState(false);
  const [loaded, setLoaded] = useState(false);
  /** 手動の更新・取り込み・元に戻すのあとに増やす */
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
        onCount?.(list.length);
        setError(undefined);
        setSelected((current) => (current && list.some((c) => c.path === current) ? current : list[0]?.path));
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [client, projectId, threadId, refreshKey, localKey, onCount]);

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

  const run = async (job: () => Promise<void>) => {
    setWorking(true);
    try {
      await job();
      reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setWorking(false);
    }
  };

  const revert = async (file: string) => {
    const ok = await confirm({
      title: '変更を破棄しますか？',
      body: '最後のコミットの状態に戻します。破棄した変更は元に戻せません。',
      targets: [{ label: 'ファイル', value: file }],
      confirmLabel: '変更を破棄',
      tone: 'danger',
    });
    if (ok) await run(() => client.revertChange(projectId, file, threadId));
  };

  const acceptAll = () =>
    run(async () => {
      for (const c of changes.filter((x) => !x.staged)) await client.acceptChange(projectId, c.path, threadId);
    });

  const current = changes.find((c) => c.path === selected);
  const diffLoading = !!selected && diff?.path !== selected;
  const lines = diffLoading ? [] : parseDiff(diff?.text ?? '');
  const unstaged = changes.filter((c) => !c.staged).length;

  return (
    <div className="panel-body">
      <div className="pt">
        <span className="muted">{!loaded ? '読み込み中' : changes.length > 0 ? `${changes.length} 件の変更` : '変更なし'}</span>
        <span className="spacer" />
        {unstaged > 1 && (
          <button type="button" className="btn ghost" onClick={() => void acceptAll()} disabled={working}>
            すべて取り込み
          </button>
        )}
        <button type="button" className="icon-btn" onClick={reload} title="更新" aria-label="更新">
          <RefreshCw />
        </button>
      </div>
      {error && <div className="note err" style={{ margin: 8 }}>{error}</div>}

      {changes.length > 0 && (
        <ul className="files" aria-label="変更されたファイル">
          {changes.map((c) => {
            const kind = KIND[c.status];
            return (
              <li key={c.path}>
                <button
                  type="button"
                  className={`file${c.path === selected ? ' sel' : ''}`}
                  onClick={() => setSelected(c.path)}
                  title={c.from ? `${c.from} → ${c.path}` : c.path}
                >
                  <span className={`kind-b ${kind.cls}`}>{kind.label}</span>
                  <FilePath path={c.path} />
                  <span className="cnt">
                    {c.added !== undefined && <span className="plus">+{c.added}</span>}
                    {c.added !== undefined && c.removed !== undefined && ' '}
                    {c.removed !== undefined && <span className="minus">−{c.removed}</span>}
                  </span>
                  {c.staged ? <Check className="s" aria-label="取り込み済み" /> : <span />}
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {current && (
        <>
          <div className="pt">
            <FilePath path={current.path} />
            <span className="spacer" />
            <button
              type="button"
              className="btn"
              disabled={working || current.staged}
              onClick={() => void run(() => client.acceptChange(projectId, current.path, threadId))}
            >
              <Check className="s" />
              {current.staged ? '取り込み済み' : '取り込み'}
            </button>
            <button type="button" className="btn" disabled={working} onClick={() => void revert(current.path)}>
              <RotateCcw className="s" />
              元に戻す
            </button>
          </div>
          <div className="diff" role="table" aria-label={`${current.path} の差分`}>
            {lines.length === 0 && <div className="note-line">{diffLoading ? '読み込み中' : '差分なし'}</div>}
            {lines.map((l, i) => {
              if (l.kind === 'hunk') {
                const m = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(l.text);
                return (
                  <div key={i} className="hunk">
                    {m ? `${m[1]} 行目付近` : l.text}
                  </div>
                );
              }
              if (l.kind === 'note') {
                return (
                  <div key={i} className="note-line">
                    {l.text}
                  </div>
                );
              }
              return (
                <div key={i} className={`dl ${l.kind}`} role="row">
                  <span className="no">{l.oldNo ?? ''}</span>
                  <span className="no">{l.newNo ?? ''}</span>
                  <span className="sg">{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ''}</span>
                  <span>{l.text}</span>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
