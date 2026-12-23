/**
 * 画面の状態（左パネルの幅・コンパクト表示・最後に開いたスレッドなど）の置き場。端末ごとに覚える。
 * デスクトップではファイルに保存する（ブラウザの localStorage は、丸ごと作り直されて消えることがあったため）。
 * 渡されない環境では localStorage を使う
 */
export interface ViewStore {
  /** 起動したときの中身 */
  initial: Record<string, string>;
  set(key: string, value: string): void;
}

const PREFIX = 'iolite.';
let store: ViewStore | undefined;
let values = new Map<string, string>();

/** 画面を描く前に1回だけ呼ぶ。以前 localStorage に入れたものは、まだ無ければ引き継ぐ */
export function initViewStore(next: ViewStore | undefined): void {
  store = next;
  values = new Map(Object.entries(next?.initial ?? {}));
  const old = globalThis.localStorage;
  if (!next || !old) return;
  for (let i = 0; i < old.length; i++) {
    const key = old.key(i);
    const value = key?.startsWith(PREFIX) ? old.getItem(key) : null;
    if (key && value !== null && !values.has(key)) viewStore.setItem(key, value);
  }
}

export const viewStore = {
  getItem(key: string): string | null {
    return store ? (values.get(key) ?? null) : (globalThis.localStorage?.getItem(key) ?? null);
  },
  setItem(key: string, value: string): void {
    if (!store) return globalThis.localStorage?.setItem(key, value);
    if (values.get(key) === value) return;
    values.set(key, value);
    store.set(key, value);
  },
};
