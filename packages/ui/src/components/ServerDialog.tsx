/**
 * サーバーモードの設定と、接続の状態の帯。
 * - 端末モード：この端末の中のエンジンを使う（既定）
 * - サーバーモード：常時起動サーバーのエンジンにつなぐ
 */
import { CloudOff, Server } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ServerState } from '../client.ts';

export interface ServerDialogProps {
  state: ServerState;
  /** 返答中のスレッドがある（端末モードから切り替えると止まる） */
  busy: boolean;
  onSave(options: { enabled: boolean; url?: string; token?: string }): Promise<void>;
  onClose(): void;
}

export function ServerDialog({ state, busy, onSave, onClose }: ServerDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const [enabled, setEnabled] = useState(state.enabled);
  const [url, setUrl] = useState(state.url);
  const [token, setToken] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);

  const ready = !enabled || (!!url.trim() && (state.hasToken || !!token.trim()));
  const submit = async () => {
    setWorking(true);
    setError(undefined);
    try {
      // うまくいくと画面が読み直される
      await onSave({ enabled, ...(url.trim() ? { url: url.trim() } : {}), ...(token.trim() ? { token: token.trim() } : {}) });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setWorking(false);
    }
  };

  return (
    <dialog
      ref={ref}
      className="dlg"
      aria-labelledby="server-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!working) onClose();
      }}
    >
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !working) void submit();
        }}
      >
        <div className="dlg-top">
          <div className="dlg-ic">
            <Server />
          </div>
          <div>
            <h2 id="server-title">サーバー</h2>
            <p>常時起動サーバーのエンジンに接続します。オフの場合は、この端末の中で動かします。</p>
          </div>
        </div>
        <label className="check">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} disabled={working} />
          サーバーモードを使用
        </label>
        <label className="field">
          接続先（この PC か Tailscale のアドレス）
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="http://100.x.y.z:47321"
            disabled={working || !enabled}
            spellCheck={false}
          />
        </label>
        <label className="field">
          合言葉
          <input
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder={state.hasToken ? '保存済み（変更する場合のみ入力）' : 'サーバーの token ファイルの中身'}
            disabled={working || !enabled}
            autoComplete="off"
          />
        </label>
        {busy && !state.enabled && enabled && <p className="field-error">返答中のスレッドがあります。切り替えると停止します。</p>}
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <div className="dlg-foot">
          <button type="button" className="btn lg" onClick={onClose} disabled={working}>
            キャンセル
          </button>
          <button type="submit" className="btn lg primary" disabled={!ready || working}>
            {working && <span className="spin" />}
            {working ? '接続を確認中' : '保存'}
          </button>
        </div>
      </form>
    </dialog>
  );
}

/** サーバーにつながっていないときの帯 */
export function ConnectionBanner({ state, onSettings }: { state?: ServerState; onSettings(): void }) {
  if (!state?.enabled || state.connection.state === 'connected') return null;
  const { connection } = state;
  const refused = connection.state === 'refused';
  return (
    <div className={`banner ${refused ? 'warn' : 'info'}`} role="status">
      <CloudOff />
      <div>
        <strong>{refused ? 'サーバーに接続できません' : 'サーバーに接続中'}</strong>
        <small>{connection.message ?? '接続すると、自動で続きが表示されます。'}</small>
      </div>
      <span className="spacer" />
      <button type="button" className="btn" onClick={onSettings}>
        設定
      </button>
    </div>
  );
}
