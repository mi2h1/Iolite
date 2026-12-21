/**
 * ブラウザペインのページの中で動かす JavaScript（文字列）。
 * 要素に data-iolite-ref="ref_N" の印を付け、Claude はその番号で要素を指せる。
 */

/** 印を付けて要素の一覧を作る。filter が interactive なら押せる・入力できるものだけ */
export function readPageScript(options: { filter: 'interactive' | 'all'; query?: string; maxChars: number }): string {
  return `(() => {
  const opts = ${JSON.stringify(options)};
  const INTERACTIVE = 'a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=switch],[role=option],[contenteditable=""],[contenteditable=true],[onclick],[tabindex]:not([tabindex="-1"])';
  const STRUCTURE = 'h1,h2,h3,h4,h5,h6,img[alt],label,li,p,th,td,dialog,nav,main,header,footer,form';
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0';
  };
  const clip = (t, n) => { t = (t || '').replace(/\\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };
  const roleOf = (el) => el.getAttribute('role') || ({ A: 'link', BUTTON: 'button', SELECT: 'combobox', TEXTAREA: 'textbox', SUMMARY: 'button', IMG: 'img', LI: 'listitem', P: 'text', TH: 'columnheader', TD: 'cell', LABEL: 'label', NAV: 'navigation', MAIN: 'main', HEADER: 'banner', FOOTER: 'contentinfo', FORM: 'form', DIALOG: 'dialog' }[el.tagName]
    || (/^H[1-6]$/.test(el.tagName) ? 'heading' : el.tagName === 'INPUT' ? ({ checkbox: 'checkbox', radio: 'radio', submit: 'button', button: 'button', range: 'slider' }[el.type] || 'textbox') : el.tagName.toLowerCase()));
  const nameOf = (el) => clip(el.getAttribute('aria-label') || (el.labels && el.labels[0] && el.labels[0].innerText) || el.getAttribute('alt') || el.getAttribute('title') || el.getAttribute('placeholder') || el.innerText || el.value || '', 80);
  let seq = Number(document.documentElement.dataset.ioliteRefSeq || 0);
  const selector = opts.filter === 'interactive' ? INTERACTIVE : INTERACTIVE + ',' + STRUCTURE;
  const lines = [];
  for (const el of document.querySelectorAll(selector)) {
    if (!visible(el)) continue;
    const name = nameOf(el);
    if (opts.query && !(roleOf(el) + ' ' + name + ' ' + (el.id || '')).toLowerCase().includes(opts.query.toLowerCase())) continue;
    if (!el.dataset.ioliteRef) { seq += 1; el.dataset.ioliteRef = 'ref_' + seq; }
    const extra = [];
    if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) extra.push(el.checked ? 'checked' : 'unchecked');
    else if ('value' in el && el.value && el.tagName !== 'BUTTON' && el.tagName !== 'LI') extra.push('value=' + JSON.stringify(clip(String(el.value), 60)));
    if (el.disabled) extra.push('disabled');
    if (el.tagName === 'A' && el.getAttribute('href')) extra.push('href=' + clip(el.getAttribute('href'), 80));
    lines.push(roleOf(el) + ' ' + JSON.stringify(name) + ' [' + el.dataset.ioliteRef + ']' + (extra.length ? ' (' + extra.join(', ') + ')' : ''));
  }
  document.documentElement.dataset.ioliteRefSeq = String(seq);
  let out = 'ページ：' + document.title + '\\n' + lines.join('\\n');
  if (out.length > opts.maxChars) out = out.slice(0, opts.maxChars) + '\\n…（以下略。filter を interactive にするか、preview_find で絞ってください）';
  return lines.length ? out : out + '\\n（該当する要素がありません）';
})()`;
}

/** ref か CSS セレクタで要素を探し、画面に入れて中心の座標（ページの CSS の px）を返す */
export function locateScript(target: { ref?: string; selector?: string }): string {
  return `(() => {
  const t = ${JSON.stringify(target)};
  const el = t.ref ? document.querySelector('[data-iolite-ref="' + t.ref + '"]') : document.querySelector(t.selector);
  if (!el) return null;
  el.scrollIntoView({ block: 'center', inline: 'center' });
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
})()`;
}

/** 入力欄・選択肢・チェックボックス・編集できる要素に値を入れる（入力のイベントも出す） */
export function formInputScript(target: { ref?: string; selector?: string }, value: string | number | boolean): string {
  return `(() => {
  const t = ${JSON.stringify(target)};
  const value = ${JSON.stringify(value)};
  const el = t.ref ? document.querySelector('[data-iolite-ref="' + t.ref + '"]') : document.querySelector(t.selector);
  if (!el) return '見つかりません';
  const fire = () => { el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
  if (el.tagName === 'SELECT') {
    const opt = [...el.options].find((o) => o.value === String(value) || o.text.trim() === String(value));
    if (!opt) return '選択肢が見つかりません：' + value;
    el.value = opt.value; fire(); return '選びました：' + opt.text.trim();
  }
  if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) {
    el.checked = value === true || value === 'true'; fire(); return el.checked ? 'チェックしました' : 'チェックを外しました';
  }
  if (el.isContentEditable) { el.focus(); el.textContent = String(value); fire(); return '入れました'; }
  if ('value' in el) {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value');
    el.focus();
    if (setter && setter.set) setter.set.call(el, String(value)); else el.value = String(value);
    fire(); return '入れました';
  }
  return 'この要素には値を入れられません';
})()`;
}

/** ref か CSS セレクタの要素を画面に入れる */
export function scrollToScript(target: { ref?: string; selector?: string }): string {
  return `(() => {
  const t = ${JSON.stringify(target)};
  const el = t.ref ? document.querySelector('[data-iolite-ref="' + t.ref + '"]') : document.querySelector(t.selector);
  if (!el) return false;
  el.scrollIntoView({ block: 'center', inline: 'center' });
  return true;
})()`;
}

/** "ctrl+shift+a" のような指定を、キーと修飾キーに分ける */
export function parseKeyCombo(combo: string): { key: string; modifiers: ('control' | 'shift' | 'alt' | 'meta')[] } {
  const parts = combo.split('+').map((p) => p.trim()).filter(Boolean);
  const map: Record<string, 'control' | 'shift' | 'alt' | 'meta'> = {
    ctrl: 'control',
    control: 'control',
    shift: 'shift',
    alt: 'alt',
    option: 'alt',
    cmd: 'meta',
    meta: 'meta',
    win: 'meta',
  };
  const modifiers: ('control' | 'shift' | 'alt' | 'meta')[] = [];
  let key = '';
  for (const p of parts) {
    const m = map[p.toLowerCase()];
    if (m && parts.length > 1) modifiers.push(m);
    else key = p;
  }
  // よく使う名前を Electron のキーの名前にそろえる
  const alias: Record<string, string> = {
    enter: 'Enter',
    return: 'Enter',
    esc: 'Escape',
    escape: 'Escape',
    tab: 'Tab',
    backspace: 'Backspace',
    delete: 'Delete',
    space: 'Space',
    up: 'Up',
    down: 'Down',
    left: 'Left',
    right: 'Right',
    arrowup: 'Up',
    arrowdown: 'Down',
    arrowleft: 'Left',
    arrowright: 'Right',
    home: 'Home',
    end: 'End',
    pageup: 'PageUp',
    pagedown: 'PageDown',
  };
  return { key: alias[key.toLowerCase()] ?? key, modifiers };
}
