/**
 * 右のパネルのブラウザ。中身は Electron のメインが重ねる別の画面（WebContentsView、タブごとに1つ）で、
 * ここではその場所を知らせ、タブ・アドレスの欄・戻る・進む・再読み込み・画面の大きさ・ミュート・ダーク／ライト・
 * 開発者ツール・書き込み（ペン）を出す。
 */
import {
  ArrowLeft,
  ArrowRight,
  Code2,
  Globe,
  Monitor,
  Moon,
  PenLine,
  Plus,
  RotateCw,
  Smartphone,
  Sun,
  SunMoon,
  Tablet,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import type { IoliteClient, PreviewPaneState, ViewportPreset } from '../client.ts';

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

const EMPTY: PreviewPaneState = { tabs: [], preset: 'desktop' };

const PRESETS: { value: ViewportPreset; label: string; icon: typeof Monitor }[] = [
  { value: 'desktop', label: 'デスクトップ', icon: Monitor },
  { value: 'tablet', label: 'タブレット', icon: Tablet },
  { value: 'mobile', label: 'スマホ', icon: Smartphone },
];

/** ダーク／ライトの切り替えの順（自動 → ライト → ダーク） */
const NEXT_SCHEME = { auto: 'light', light: 'dark', dark: 'auto' } as const;

/** タブの見出し（題名がなければ URL の最後の部分） */
const tabLabel = (t: { title: string; url: string }) =>
  t.title || t.url.replace(/^[a-z]+:\/\//i, '').replace(/[?#].*$/, '').split('/').filter(Boolean).pop() || '新しいタブ';

export function BrowserPanel({ api, visible, onAnnotate, onError }: BrowserPanelProps) {
  const [pane, setPane] = useState<PreviewPaneState>(EMPTY);
  const [address, setAddress] = useState('');
  const [editing, setEditing] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const overlay = useOverlayOpen();
  const shown = visible && !overlay;
  const active = pane.active;
  const scheme = pane.colorScheme ?? 'auto';

  useEffect(() => {
    void api.state().then(setPane).catch(() => undefined);
    return api.onState(setPane);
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

  const run = (p: Promise<unknown>) => void p.catch(onError);

  return (
    <div className="browser">
      <div className="browser-tabs" role="tablist" aria-label="ブラウザのタブ">
        {pane.tabs.map((t) => (
          <div key={t.id} className={`browser-tab${t.active ? ' on' : ''}`} title={t.url}>
            <button
              type="button"
              role="tab"
              aria-selected={t.active}
              className="browser-tab-label"
              onClick={() => run(api.tab('select', t.id))}
              onAuxClick={(e) => {
                if (e.button === 1) run(api.tab('close', t.id));
              }}
            >
              {t.loading ? <span className="spin" /> : <Globe className="s" />}
              <span>{tabLabel(t)}</span>
            </button>
            <button type="button" className="browser-tab-x" onClick={() => run(api.tab('close', t.id))} aria-label="タブを閉じる" title="タブを閉じる">
              <X className="s" />
            </button>
          </div>
        ))}
        <button type="button" className="icon-btn" onClick={() => run(api.tab('new'))} aria-label="新しいタブ" title="新しいタブ">
          <Plus />
        </button>
      </div>
      <form className="browser-bar" onSubmit={submit}>
        <button type="button" className="icon-btn" onClick={() => api.nav('back')} disabled={!active?.canGoBack} aria-label="戻る" title="戻る">
          <ArrowLeft />
        </button>
        <button
          type="button"
          className="icon-btn"
          onClick={() => api.nav('forward')}
          disabled={!active?.canGoForward}
          aria-label="進む"
          title="進む"
        >
          <ArrowRight />
        </button>
        <button type="button" className="icon-btn" onClick={() => api.nav('reload')} disabled={!active?.url} aria-label="再読み込み" title="再読み込み">
          <RotateCw className={active?.loading ? 'spin-icon' : undefined} />
        </button>
        <input
          className="browser-url"
          value={editing ? address : (active?.url ?? '')}
          onFocus={() => {
            setAddress(active?.url ?? '');
            setEditing(true);
          }}
          onBlur={() => setEditing(false)}
          onChange={(e) => setAddress(e.target.value)}
          placeholder="localhost:5173 やファイルの場所"
          aria-label="アドレス"
          spellCheck={false}
        />
        <div className="seg browser-preset" role="radiogroup" aria-label="画面の大きさ">
          {PRESETS.map((p) => {
            const Icon = p.icon;
            return (
              <button
                key={p.value}
                type="button"
                role="radio"
                aria-checked={pane.preset === p.value}
                className={pane.preset === p.value ? 'on' : ''}
                onClick={() => run(api.resize(p.value))}
                title={p.label}
                aria-label={p.label}
              >
                <Icon />
              </button>
            );
          })}
        </div>
        <button
          type="button"
          className={`icon-btn${pane.muted ? ' on' : ''}`}
          onClick={() => run(api.mute(!pane.muted))}
          aria-pressed={!!pane.muted}
          aria-label="ミュート"
          title={pane.muted ? 'ミュートを解除' : 'ミュート'}
        >
          {pane.muted ? <VolumeX /> : <Volume2 />}
        </button>
        <button
          type="button"
          className={`icon-btn${scheme !== 'auto' ? ' on' : ''}`}
          onClick={() => run(api.resize(undefined, NEXT_SCHEME[scheme]))}
          aria-label="ダーク／ライト"
          title={`ダーク／ライト：${scheme === 'auto' ? '自動' : scheme === 'light' ? 'ライト' : 'ダーク'}（押すと切り替え）`}
        >
          {scheme === 'light' ? <Sun /> : scheme === 'dark' ? <Moon /> : <SunMoon />}
        </button>
        <button type="button" className="icon-btn" onClick={() => api.nav('devtools')} disabled={!active?.url} aria-label="開発者ツール" title="開発者ツール">
          <Code2 />
        </button>
        <button
          type="button"
          className="icon-btn"
          onClick={() =>
            void api
              .capture()
              .then(onAnnotate)
              .catch(onError)
          }
          disabled={!active?.url}
          aria-label="書き込んで添付"
          title="いまの画面にペンで書き込んで添付"
        >
          <PenLine />
        </button>
      </form>
      <div className="browser-body" ref={bodyRef}>
        {!active?.url && (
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
