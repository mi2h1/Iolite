/** Claude が作った図・デザイン案（show_visual）を、会話の中に映すカード */
import { Maximize2, X } from 'lucide-react';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { MAX_HEIGHT, readFromFrame, type ToFrame, type Visual, VISUAL_VARS } from '../visual-frame.ts';

/** 枠の土台の場所（使えない環境では undefined） */
export const VisualFrameContext = createContext<string | undefined>(undefined);

const MIN_HEIGHT = 60;

function currentTheme() {
  const css = getComputedStyle(document.documentElement);
  return { vars: Object.fromEntries(VISUAL_VARS.map((k) => [k, css.getPropertyValue(k).trim()])), scheme: css.colorScheme };
}

function VisualFrame({ visual, url, fill, onPrompt }: { visual: Visual; url: string; fill?: boolean; onPrompt?(text: string): void }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(200);
  const { html, title } = visual;

  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    // 枠は別の場所として扱われ、送り先を指定できない（'*'）。送るのは図の中身と色だけ
    const post = (m: ToFrame) => frame.contentWindow?.postMessage(m, '*');
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frame.contentWindow) return;
      const m = readFromFrame(e.data);
      if (m?.type === 'ready') post({ type: 'render', html, fit: !fill, ...currentTheme() });
      else if (m?.type === 'height') setHeight(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.ceil(m.height))));
      // 図の中を押したときだけ受け取る（勝手に入力欄を書き換えさせない）
      else if (m?.type === 'prompt' && document.activeElement === frame) onPrompt?.(m.text);
    };
    const onTheme = () => post({ type: 'theme', ...currentTheme() });
    const observer = new MutationObserver(onTheme);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    const light = matchMedia('(prefers-color-scheme: light)');
    light.addEventListener('change', onTheme);
    window.addEventListener('message', onMessage);
    return () => {
      observer.disconnect();
      light.removeEventListener('change', onTheme);
      window.removeEventListener('message', onMessage);
    };
  }, [html, fill, onPrompt]);

  return <iframe ref={ref} className="visual-frame" src={url} sandbox="allow-scripts" title={title} style={fill ? undefined : { height }} />;
}

export function VisualCard({ visual, onPrompt }: { visual: Visual; onPrompt?(text: string): void }) {
  const url = useContext(VisualFrameContext);
  const [large, setLarge] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (large) dialog.current?.showModal();
  }, [large]);

  return (
    <figure className="visual">
      <figcaption>
        <span className="visual-title">{visual.title}</span>
        {url && (
          <button type="button" className="icon-btn" onClick={() => setLarge(true)} title="拡大" aria-label={`${visual.title} を拡大`}>
            <Maximize2 className="s" />
          </button>
        )}
      </figcaption>
      {url ? <VisualFrame visual={visual} url={url} onPrompt={onPrompt} /> : <p className="visual-none">この環境では図を表示できません</p>}
      {large && url && (
        <dialog ref={dialog} className="visual-dialog" onClose={() => setLarge(false)} aria-label={visual.title}>
          <div className="visual-bar">
            <span className="visual-title">{visual.title}</span>
            <button type="button" className="icon-btn" onClick={() => dialog.current?.close()} title="閉じる" aria-label="閉じる">
              <X className="s" />
            </button>
          </div>
          <VisualFrame
            visual={visual}
            url={url}
            fill
            onPrompt={
              onPrompt &&
              ((text) => {
                dialog.current?.close();
                onPrompt(text);
              })
            }
          />
        </dialog>
      )}
    </figure>
  );
}
