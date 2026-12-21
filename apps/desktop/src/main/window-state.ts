/**
 * ウィンドウの大きさ・位置・最大化を覚えておき、次に開くときに戻す（端末ローカル。userData の window-state.json）。
 * 覚えた位置がいまの画面のどれにもかからない（モニターを外したなど）ときは、位置は戻さず大きさだけ使う。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import type { BrowserWindow, Rectangle } from 'electron';

export interface WindowState {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized: boolean;
}

const DEFAULT: WindowState = { width: 1280, height: 820, maximized: false };

/** 覚えた状態を読む。workAreas（各画面の作業領域）にかからない位置は捨てる */
export function loadWindowState(file: string, workAreas: Rectangle[], min: { width: number; height: number }): WindowState {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return DEFAULT;
  }
  if (typeof raw !== 'object' || raw === null) return DEFAULT;
  const o = raw as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : undefined);
  const width = Math.max(num(o['width']) ?? DEFAULT.width, min.width);
  const height = Math.max(num(o['height']) ?? DEFAULT.height, min.height);
  const x = num(o['x']);
  const y = num(o['y']);
  const state: WindowState = { width, height, maximized: o['maximized'] === true };
  if (x === undefined || y === undefined) return state;
  // タイトルバーのあたり（左上から 100×40）が、どこかの画面に入っていれば位置も戻す
  const visible = workAreas.some(
    (a) => x + 100 > a.x && x < a.x + a.width && y + 40 > a.y && y < a.y + a.height,
  );
  return visible ? { ...state, x, y } : state;
}

/** 閉じるときに、最大化を解いたときの大きさ・位置と、最大化していたかを書く */
export function trackWindowState(win: BrowserWindow, file: string): void {
  win.on('close', () => {
    try {
      const b = win.getNormalBounds();
      const state: WindowState = { x: b.x, y: b.y, width: b.width, height: b.height, maximized: win.isMaximized() };
      writeFileSync(file, JSON.stringify(state), 'utf8');
    } catch {
      // 書けなくても閉じるのは止めない
    }
  });
}
