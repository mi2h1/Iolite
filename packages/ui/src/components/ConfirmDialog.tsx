import { AlertTriangle, type LucideIcon, Trash2 } from 'lucide-react';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';

export interface ConfirmOptions {
  /** 何をするか（「変更を破棄しますか？」） */
  title: string;
  /** どうなるか */
  body?: string;
  /** 対象（ファイル名・ブランチ名など）。等幅で枠に分けて出す */
  targets?: { label: string; value: string }[];
  /** 確定のボタン（動詞で：「変更を破棄」「ブランチを分ける」） */
  confirmLabel: string;
  /** danger：取り戻せない操作（赤いボタン、最初のフォーカスはキャンセル） */
  tone?: 'normal' | 'warn' | 'danger';
  icon?: LucideIcon;
}

type Confirm = (options: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<Confirm>(() => Promise.resolve(false));

/** アプリ内の確認ダイアログを出す（OS のダイアログは使わない） */
export const useConfirm = () => useContext(ConfirmContext);

function ConfirmDialog({ options, onClose }: { options: ConfirmOptions; onClose(ok: boolean): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const okRef = useRef<HTMLButtonElement>(null);
  const tone = options.tone ?? 'normal';
  const Icon = options.icon ?? (tone === 'danger' ? Trash2 : AlertTriangle);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    // 取り戻せない操作は、最初のフォーカスをキャンセルに置く
    (tone === 'danger' ? cancelRef : okRef).current?.focus();
    return () => dialog?.close();
  }, [tone]);

  return (
    <dialog
      ref={ref}
      className="dlg"
      aria-labelledby="confirm-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose(false);
      }}
    >
      <div className="dlg-top">
        <div className={`dlg-ic${tone === 'normal' ? '' : ` ${tone}`}`}>
          <Icon />
        </div>
        <div>
          <h2 id="confirm-title">{options.title}</h2>
          {options.body && <p>{options.body}</p>}
        </div>
      </div>
      {options.targets && options.targets.length > 0 && (
        <dl className="target">
          {options.targets.map((t) => (
            <div key={t.label} style={{ display: 'contents' }}>
              <dt>{t.label}</dt>
              <dd title={t.value}>{t.value}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className="dlg-foot">
        <button ref={cancelRef} type="button" className="btn lg" onClick={() => onClose(false)}>
          キャンセル
        </button>
        <button
          ref={okRef}
          type="button"
          className={`btn lg ${tone === 'danger' ? 'danger' : 'primary'}`}
          onClick={() => onClose(true)}
        >
          {options.confirmLabel}
        </button>
      </div>
    </dialog>
  );
}

/** 確認ダイアログを使えるようにする（App のいちばん外側に置く） */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<{ options: ConfirmOptions; resolve(ok: boolean): void }>();

  const confirm = useCallback<Confirm>(
    (options) => new Promise<boolean>((resolve) => setPending({ options, resolve })),
    [],
  );

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {pending && (
        <ConfirmDialog
          options={pending.options}
          onClose={(ok) => {
            pending.resolve(ok);
            setPending(undefined);
          }}
        />
      )}
    </ConfirmContext.Provider>
  );
}
