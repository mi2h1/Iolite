/** 画面の状態（左パネルの幅・コンパクト表示など）をファイルに覚える（端末ローカル。userData の view-state.json） */
import { readFileSync, renameSync, writeFileSync } from 'node:fs';

const MAX_VALUE = 200_000;

export class ViewStateFile {
  readonly #file: string;
  readonly #delay: number;
  #values: Record<string, string> = {};
  #timer: NodeJS.Timeout | undefined;

  constructor(file: string, delay = 300) {
    this.#file = file;
    this.#delay = delay;
    try {
      const data: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (typeof data === 'object' && data !== null) {
        for (const [k, v] of Object.entries(data)) if (isKey(k) && typeof v === 'string') this.#values[k] = v;
      }
    } catch {
      // まだ無い・壊れているなら、空から始める
    }
  }

  get values(): Record<string, string> {
    return { ...this.#values };
  }

  set(key: unknown, value: unknown): void {
    if (!isKey(key) || typeof value !== 'string' || value.length > MAX_VALUE) return;
    this.#values[key] = value;
    this.#timer ??= setTimeout(() => this.flush(), this.#delay);
  }

  /** まだ書いていない変更を書く。途中で落ちても壊れないよう、別の名前で書いてから入れ替える */
  flush(): void {
    if (!this.#timer) return;
    clearTimeout(this.#timer);
    this.#timer = undefined;
    try {
      writeFileSync(`${this.#file}.tmp`, JSON.stringify(this.#values), 'utf8');
      renameSync(`${this.#file}.tmp`, this.#file);
    } catch (err) {
      console.error('画面の状態を保存できませんでした', err);
    }
  }
}

const isKey = (v: unknown): v is string => typeof v === 'string' && /^iolite\.\w{1,40}$/.test(v);
