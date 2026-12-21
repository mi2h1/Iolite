/**
 * チャットの中のリンク。
 * - クリック：localhost とファイルはブラウザペインで、外のサイトは既定のブラウザで開く
 * - 右クリック：独自のメニュー（開く・既定のアプリで開く・エクスプローラーで表示・コンテキストとして添付・
 *   コピー（押すとそのままコピー、子メニューでリンクの文字・URL・絶対パス・相対パス・行番号つき））
 */
import { ChevronRight, Copy, ExternalLink, FolderOpen, Globe, Paperclip, SquareArrowOutUpRight } from 'lucide-react';
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from 'react';
import type { LinkInfo } from '../client.ts';

export interface LinkActions {
  resolve(href: string): Promise<LinkInfo>;
  open(href: string, how?: 'pane' | 'external' | 'app'): Promise<void>;
  reveal(href: string): Promise<void>;
  copy(text: string): void;
  /** ファイルをコンテキストとして添付する（使えなければ undefined） */
  attach?: (path: string) => Promise<void>;
  onError(err: unknown): void;
  /** Mac なら「Finder で表示」 */
  mac: boolean;
}

export const LinkActionsContext = createContext<LinkActions | undefined>(undefined);

/** 子供の要素から、表示されている文字を取り出す（リンクの文字のコピー用） */
function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node && typeof node === 'object' && 'props' in node) {
    return textOf((node as { props: { children?: ReactNode } }).props.children);
  }
  return '';
}

type Item = { label: string; icon?: ReactNode; run(): void; disabled?: boolean; danger?: boolean };

export function ChatLink({ href, children }: { href?: string; children?: ReactNode }) {
  const actions = useContext(LinkActionsContext);
  const [menu, setMenu] = useState<{ x: number; y: number; info?: LinkInfo }>();
  const [copyOpen, setCopyOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  // 外を押す・Esc・スクロールで閉じる
  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (e instanceof MouseEvent && menuRef.current?.contains(e.target as Node)) return;
      setMenu(undefined);
      setCopyOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close(e);
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', close);
    document.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', close);
      document.removeEventListener('scroll', close, true);
    };
  }, [menu]);

  if (!href || !actions) {
    return (
      <a href={href} target="_blank" rel="noreferrer">
        {children}
      </a>
    );
  }

  const run = (p: Promise<unknown>) => void p.catch(actions.onError);
  const done = (fn: () => void) => () => {
    setMenu(undefined);
    setCopyOpen(false);
    fn();
  };

  const info = menu?.info;
  const items: Item[] = [];
  const copies: { label: string; value: string }[] = [];
  if (info) {
    const text = textOf(children).trim();
    if (info.kind === 'local' || info.kind === 'file') {
      items.push({
        label: 'ブラウザペインで開く',
        icon: <Globe className="s" />,
        run: done(() => run(actions.open(href, 'pane'))),
        disabled: info.kind === 'file' && (!info.exists || info.isDir),
      });
    }
    if (info.kind === 'web' || info.kind === 'local') {
      items.push({ label: '既定のブラウザで開く', icon: <ExternalLink className="s" />, run: done(() => run(actions.open(href, 'external'))) });
    }
    if (info.kind === 'file') {
      items.push({
        label: '既定のアプリで開く',
        icon: <SquareArrowOutUpRight className="s" />,
        run: done(() => run(actions.open(href, 'app'))),
        disabled: !info.exists,
      });
      items.push({
        label: actions.mac ? 'Finder で表示' : 'エクスプローラーで表示',
        icon: <FolderOpen className="s" />,
        run: done(() => run(actions.reveal(href))),
        disabled: !info.exists,
      });
      if (actions.attach && info.path) {
        const path = info.path;
        items.push({
          label: 'コンテキストとして添付',
          icon: <Paperclip className="s" />,
          run: done(() => run(actions.attach!(path))),
          disabled: !info.exists || info.isDir,
        });
      }
    }
    if (info.url && info.kind !== 'file') copies.push({ label: 'URL', value: info.url });
    if (info.path) copies.push({ label: '絶対パス', value: info.path });
    if (info.relative) copies.push({ label: '相対パス', value: info.relative });
    if (info.line && (info.relative ?? info.path)) copies.push({ label: '行番号つき', value: `${info.relative ?? info.path}:${info.line}` });
    if (text && !copies.some((c) => c.value === text)) copies.push({ label: 'リンクの文字', value: text });
    if (!copies.length) copies.push({ label: 'リンク', value: info.href });
  }
  const primary = copies[0];

  // 画面の端からはみ出さないように置く
  const pos = menu
    ? { left: Math.min(menu.x, window.innerWidth - 240), top: Math.min(menu.y, window.innerHeight - (items.length + 1) * 32 - 16) }
    : undefined;

  return (
    <>
      <a
        href={href}
        onClick={(e) => {
          e.preventDefault();
          run(actions.open(href, 'pane'));
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          const at = { x: e.clientX, y: e.clientY };
          setMenu(at);
          actions
            .resolve(href)
            .then((resolved) => setMenu((m) => (m ? { ...m, info: resolved } : m)))
            .catch(actions.onError);
        }}
        title={href}
      >
        {children}
      </a>
      {menu && pos && (
        <div className="ctx-menu" role="menu" ref={menuRef} style={pos}>
          {!info && <div className="ctx-loading">…</div>}
          {items.map((it) => (
            <button key={it.label} type="button" role="menuitem" disabled={it.disabled} onClick={it.run}>
              {it.icon}
              <span>{it.label}</span>
            </button>
          ))}
          {info && primary && (
            <div className="ctx-sub" onMouseEnter={() => setCopyOpen(true)} onMouseLeave={() => setCopyOpen(false)}>
              {items.length > 0 && <div className="ctx-sep" />}
              <button
                type="button"
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={copyOpen}
                onClick={done(() => actions.copy(primary.value))}
                title={`${primary.label}をコピー：${primary.value}`}
              >
                <Copy className="s" />
                <span>コピー</span>
                <ChevronRight className="s chev" />
              </button>
              {copyOpen && (
                <div className={`ctx-menu ctx-child${pos.left > window.innerWidth - 480 ? ' left' : ''}`} role="menu">
                  {copies.map((c) => (
                    <button key={c.label} type="button" role="menuitem" onClick={done(() => actions.copy(c.value))} title={c.value}>
                      <span>{c.label}</span>
                      <small>{c.value}</small>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
}
