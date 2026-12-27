/**
 * Iolite のフォルダ（セーブデータ・アイデア・タスク・プロジェクトの置き場）を変える画面。
 * 場所だけ変えるか、関連ファイルも一緒に移すかを選ぶ。
 */
import { FolderCog } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { CopyProgress, FolderChangePlan, IoliteClient } from '../client.ts';

export interface IoliteFolderDialogProps {
  api: NonNullable<IoliteClient['ioliteFolder']>;
  /** 場所が変わった（プロジェクトの一覧を読み直す） */
  onChanged(): void;
  onClose(): void;
}

const gb = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`);
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export function progressText(p: CopyProgress | undefined): string {
  if (!p || p.total === 0) return 'ファイルを確認中';
  const count = `${p.done.toLocaleString()} / ${p.total.toLocaleString()} ファイル`;
  return p.phase === 'verify' ? `照合中：${count}` : `コピー中：${count}（${gb(p.bytes)} / ${gb(p.totalBytes)}）`;
}

export function IoliteFolderDialog({ api, onChanged, onClose }: IoliteFolderDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const [current, setCurrent] = useState<string>();
  const [plan, setPlan] = useState<FolderChangePlan>();
  const [move, setMove] = useState(true);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [working, setWorking] = useState<'pick' | 'apply' | 'cancel'>();
  const [progress, setProgress] = useState<CopyProgress>();
  const [error, setError] = useState<string>();
  /** 変え終わった（left は、ごみ箱へ移せずに残った元のフォルダ） */
  const [done, setDone] = useState<{ base: string; left: string[] }>();

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);
  useEffect(() => {
    api.state().then((s) => setCurrent(s.base), (err: unknown) => setError(errorText(err)));
    return api.onProgress(setProgress);
  }, [api]);

  const pick = async () => {
    setWorking('pick');
    setError(undefined);
    try {
      const next = await api.pick();
      if (!next) return;
      setPlan(next);
      setPicked(new Set(next.items.filter((i) => i.selected).map((i) => i.id)));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setWorking(undefined);
    }
  };

  const apply = async () => {
    if (!plan) return;
    setWorking('apply');
    setError(undefined);
    setProgress(undefined);
    try {
      const { left } = await api.apply(plan.base, move ? [...picked] : []);
      setDone({ base: plan.base, left });
      onChanged();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setWorking(undefined);
    }
  };

  const applying = working === 'apply' || working === 'cancel';
  const ready = !!plan && !plan.problem && !working && (!move || picked.size > 0);

  return (
    <dialog
      ref={ref}
      className="dlg"
      aria-labelledby="iolite-folder-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!working) onClose();
      }}
    >
      <div className="dlg-top">
        <div className="dlg-ic">
          <FolderCog />
        </div>
        <div>
          <h2 id="iolite-folder-title">Iolite のフォルダ</h2>
          <p>セーブデータ・アイデア・タスク・プロジェクトを置く場所です。</p>
        </div>
      </div>

      {done ? (
        <>
          <p>
            フォルダを <span className="mono">{done.base}</span> に変更しました。
          </p>
          {done.left.length > 0 && (
            <>
              <p className="field-error">使用中などの理由で、次の元のフォルダをごみ箱へ移せませんでした。コピーは完了しているため、不要であれば削除してください。</p>
              <ul className="folder-left">
                {done.left.map((f) => (
                  <li key={f} className="mono">
                    {f}
                  </li>
                ))}
              </ul>
            </>
          )}
          <div className="dlg-foot">
            <button type="button" className="btn lg primary" onClick={onClose}>
              閉じる
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="field">
            {plan ? '変更後のフォルダ' : 'いまのフォルダ'}
            <div className="folder-pick">
              <span className="mono" title={plan?.base ?? current}>
                {plan?.base ?? current ?? ''}
              </span>
              <button type="button" className="btn" onClick={() => void pick()} disabled={!!working}>
                変更
              </button>
            </div>
          </div>
          {plan?.problem && <p className="field-error">{plan.problem}</p>}
          {plan && !plan.problem && !applying && (
            <>
              <div className="folder-modes" role="radiogroup" aria-label="関連ファイル">
                <label className="check">
                  <input type="radio" name="folder-move" checked={move} onChange={() => setMove(true)} disabled={!!working} />
                  関連ファイルを移動する
                </label>
                <label className="check">
                  <input type="radio" name="folder-move" checked={!move} onChange={() => setMove(false)} disabled={!!working} />
                  移動しない（これから作るものだけ、新しいフォルダに置く）
                </label>
              </div>
              {move && (
                <>
                  <div className="folder-items">
                    {plan.items.map((i) => (
                      <label key={i.id} className={`check${i.blocked ? ' off' : ''}`} title={i.from}>
                        <input
                          type="checkbox"
                          checked={picked.has(i.id)}
                          disabled={!!i.blocked || !!working}
                          onChange={() =>
                            setPicked((s) => {
                              const next = new Set(s);
                              if (!next.delete(i.id)) next.add(i.id);
                              return next;
                            })
                          }
                        />
                        <span>
                          {i.name}
                          <small>{i.blocked ?? i.from}</small>
                        </span>
                      </label>
                    ))}
                  </div>
                  <p className="muted-note folder-note">
                    コピーと照合が終わってから切り替え、元のフォルダはごみ箱へ移します。移動したプロジェクトの会話は、要約を引き継いだ新しいセッションで続きます。開発サーバーなどは先に終了してください。
                  </p>
                </>
              )}
            </>
          )}
          {applying && (
            <div className="folder-progress" role="status">
              <progress max={progress?.phase === 'verify' ? progress.total : progress?.totalBytes || 1} value={progress ? (progress.phase === 'verify' ? progress.done : progress.bytes) : undefined} />
              <small>{working === 'cancel' ? '中止しています' : move ? progressText(progress) : '切り替え中'}</small>
            </div>
          )}
          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
          <div className="dlg-foot">
            {applying && move ? (
              <button
                type="button"
                className="btn lg"
                disabled={working === 'cancel'}
                onClick={() => {
                  setWorking('cancel');
                  api.cancel();
                }}
              >
                中止
              </button>
            ) : (
              <button type="button" className="btn lg" onClick={onClose} disabled={!!working}>
                {plan ? 'キャンセル' : '閉じる'}
              </button>
            )}
            {plan && (
              <button type="button" className="btn lg primary" onClick={() => void apply()} disabled={!ready}>
                {applying && <span className="spin" />}
                {move ? '移動して変更' : '変更'}
              </button>
            )}
          </div>
        </>
      )}
    </dialog>
  );
}
