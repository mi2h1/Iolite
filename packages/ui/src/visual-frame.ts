/**
 * Claude が作った図・デザイン案（show_visual）を映す枠。
 * 中身はプログラムを含むので、アプリ本体と切り離した別の場所（iolite-visual:）で動かし、
 * ファイル・通信・アプリの機能には触れさせない。本体とは postMessage だけでやりとりする。
 */

export const VISUAL_SCHEME = 'iolite-visual';
export const VISUAL_FRAME_URL = `${VISUAL_SCHEME}://frame/`;

/** 枠の中で許すこと：その場に書かれたスタイルとスクリプト、埋め込みの画像・フォントだけ。通信は一切しない */
export const VISUAL_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data:',
  'font-src data:',
  "form-action 'none'",
  "base-uri 'none'",
  'sandbox allow-scripts',
].join('; ');

/** 枠へ渡すアプリの色など（styles.css の変数） */
export const VISUAL_VARS = [
  '--bg', '--surface', '--raised', '--hover', '--border', '--border-strong', '--text', '--text-2', '--muted',
  '--accent', '--accent-soft', '--accent-text', '--ok', '--warn', '--warn-soft', '--danger', '--danger-soft', '--font', '--mono',
] as const;

/** 本体 → 枠 */
export type ToFrame = { type: 'render'; html: string; /** 高さを中身に合わせる（収まるので縦のスクロールバーを出さない） */ fit: boolean; vars: Record<string, string>; scheme: string } | { type: 'theme'; vars: Record<string, string>; scheme: string };

/** 枠 → 本体。中身はどうとでも書けるので、確かめてから使う */
export type FromFrame = { type: 'ready' } | { type: 'height'; height: number } | { type: 'prompt'; text: string };

export const MAX_PROMPT = 2000;
/** 会話の中での枠の高さの上限。これより長い中身は、枠の中でスクロールする */
export const MAX_HEIGHT = 4000;

export function readFromFrame(data: unknown): FromFrame | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const d = data as Record<string, unknown>;
  if (d.type === 'ready') return { type: 'ready' };
  if (d.type === 'height' && typeof d.height === 'number' && Number.isFinite(d.height)) return { type: 'height', height: d.height };
  if (d.type === 'prompt' && typeof d.text === 'string' && d.text.trim()) return { type: 'prompt', text: d.text.trim().slice(0, MAX_PROMPT) };
  return undefined;
}

export interface Visual {
  title: string;
  html: string;
}

/** 道具の入力から図を読む（記録から読んだものは JSON の文字列）。途中で切れているなど、読めなければ undefined */
export function readVisual(input: unknown): Visual | undefined {
  let v = input;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v) as unknown;
    } catch {
      return undefined;
    }
  }
  if (typeof v !== 'object' || v === null) return undefined;
  const { title, html } = v as Record<string, unknown>;
  if (typeof html !== 'string' || !html.trim()) return undefined;
  return { title: typeof title === 'string' && title ? title : '図', html };
}

/** 枠の土台。中身は postMessage で受け取って入れる */
export const VISUAL_FRAME_HTML = `<!doctype html>
<html lang="ja">
<meta charset="utf-8">
<style>
*{box-sizing:border-box}
html{background:var(--surface);color:var(--text);font:13px/1.6 var(--font);overflow-x:auto;scrollbar-width:thin;scrollbar-color:var(--border-strong) transparent}
body{margin:0;padding:16px}
button{font:inherit}
</style>
<body>
<div id="iolite-root"></div>
<script>
(() => {
  const send = (m) => parent.postMessage(m, '*');
  const theme = (m) => {
    for (const k of Object.keys(m.vars)) document.documentElement.style.setProperty(k, m.vars[k]);
    document.documentElement.style.colorScheme = m.scheme;
  };
  window.sendPrompt = (text) => send({ type: 'prompt', text: String(text) });
  let done = false;
  addEventListener('message', (e) => {
    if (e.source !== parent) return;
    if (e.data.type === 'theme') return theme(e.data);
    if (e.data.type !== 'render' || done) return;
    done = true;
    theme(e.data);
    const root = document.getElementById('iolite-root');
    // innerHTML ではスクリプトが動かないので、この形で入れる
    root.append(document.createRange().createContextualFragment(e.data.html));
    // 読み込みの完了を待つ書き方のスクリプトも動くように、もう一度知らせる
    document.dispatchEvent(new Event('DOMContentLoaded'));
    window.dispatchEvent(new Event('load'));
    const measure = () => {
      const height = Math.ceil(document.body.getBoundingClientRect().height);
      document.documentElement.style.overflowY = e.data.fit && height <= ${MAX_HEIGHT} ? 'hidden' : 'auto';
      send({ type: 'height', height });
    };
    new ResizeObserver(measure).observe(document.body);
    measure();
  });
  send({ type: 'ready' });
})();
</script>
</body>
</html>
`;
