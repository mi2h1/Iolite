/**
 * 右のパネルのブラウザ。中身は Electron のメインが重ねる別の画面（WebContentsView）で、
 * ここではその場所を知らせ、アドレスの欄・戻る・進む・再読み込み・書き込み（ペン）のボタンを出す。
 */
import { ArrowLeft, ArrowRight, Globe, PenLine, RotateCw } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import type { IoliteClient, PreviewState } from '../client.ts';

type PreviewApi = NonNullable<IoliteClient['preview']>;

export interface BrowserPanelProps {
  api: PreviewApi;
  /** このタブを見ているか（見ていなければ中身を隠す） */
  visible: boolean;
  /** いまの画面に書き込む（画像を渡す） */
  onAnnotate(image: string): void;
  onError(err: unknown): void;
}

/** ダイアログなどが開いているか（ペインは画面の上に重なるので、そのあいだは隠す） */
function useOverlayOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const check = () => setOpen(!!document.querySelector('dialog[open], .setup, .annot'));
    const observer = new MutationObserver(check);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
    return () => observer.disconnect();
  }, []);
  return open;
}

export function BrowserPanel({ api, visible, onAnnotate, onError }: BrowserPanelProps) {
  const [state, setState] = useState<PreviewState>({ url: '', title: '', loading: false, canGoBack: false, canGoForward: false });
  const [address, setAddress] = useState('');
  const [editing, setEditing] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const overlay = useOverlayOpen();
  const shown = visible && !overlay;

  useEffect(() => {
    void api.state().then(setState).catch(() => undefined);
    return api.onState(setState);
  }, [api]);

  // ペインの場所を知らせる（大きさが変わったら知らせ直す。隠すときは null）
  useEffect(() => {
    const el = bodyRef.current;
    if (!el || !shown) {
      api.setBounds(null);
      return;
    }
    const send = () => {
      const r = el.getBoundingClientRect();
      api.setBounds({ x: r.left, y: r.top, width: r.width, height: r.height });
    };
    send();
    const observer = new ResizeObserver(send);
    observer.observe(el);
    window.addEventListener('resize', send);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', send);
      api.setBounds(null);
    };
  }, [api, shown]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const target = address.trim();
    setEditing(false);
    if (target) void api.open(target).catch(onError);
  };

  const annotate = () => {
    void api
      .capture()
      .then(onAnnotate)
      .catch(onError);
  };

  return (
    <div className="browser">
      <form className="browser-bar" onSubmit={submit}>
        <button type="button" className="icon-btn" onClick={() => api.nav('back')} disabled={!state.canGoBack} aria-label="戻る" title="戻る">
          <ArrowLeft />
        </button>
        <button
          type="button"
          className="icon-btn"
          onClick={() => api.nav('forward')}
          disabled={!state.canGoForward}
          aria-label="進む"
          title="進む"
        >
          <ArrowRight />
        </button>
        <button type="button" className="icon-btn" onClick={() => api.nav('reload')} disabled={!state.url} aria-label="再読み込み" title="再読み込み">
          <RotateCw className={state.loading ? 'spin-icon' : undefined} />
        </button>
        <input
          className="browser-url"
          value={editing ? address : state.url}
          onFocus={() => {
            setAddress(state.url);
            setEditing(true);
          }}
          onBlur={() => setEditing(false)}
          onChange={(e) => setAddress(e.target.value)}
          placeholder="localhost:5173 やファイルの場所"
          aria-label="アドレス"
          spellCheck={false}
        />
        <button
          type="button"
          className="icon-btn"
          onClick={annotate}
          disabled={!state.url}
          aria-label="書き込んで添付"
          title="いまの画面にペンで書き込んで添付"
        >
          <PenLine />
        </button>
      </form>
      <div className="browser-body" ref={bodyRef}>
        {!state.url && (
          <div className="panel-empty">
            <Globe />
            <p>
              開発サーバー（localhost）や、作業フォルダの中のファイルを開けます。Claude が作ったものを見せるときも、ここに開きます。
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
