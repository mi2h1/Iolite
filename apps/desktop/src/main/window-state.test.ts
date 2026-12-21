import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadWindowState } from './window-state.ts';

const screen = [{ x: 0, y: 0, width: 1920, height: 1040 }];
const min = { width: 760, height: 480 };
const file = (data: unknown) => {
  const f = path.join(mkdtempSync(path.join(tmpdir(), 'iolite-win-')), 'window-state.json');
  writeFileSync(f, JSON.stringify(data));
  return f;
};

describe('ウィンドウの状態', () => {
  it('覚えた大きさ・位置・最大化を戻す', () => {
    expect(loadWindowState(file({ x: 100, y: 50, width: 1400, height: 900, maximized: true }), screen, min)).toEqual({
      x: 100,
      y: 50,
      width: 1400,
      height: 900,
      maximized: true,
    });
  });

  it('画面の外の位置は捨て、小さすぎる大きさは最小に合わせ、読めなければ既定にする', () => {
    expect(loadWindowState(file({ x: 5000, y: 50, width: 300, height: 200 }), screen, min)).toEqual({
      width: 760,
      height: 480,
      maximized: false,
    });
    expect(loadWindowState(path.join(tmpdir(), 'no-such-iolite.json'), screen, min)).toEqual({
      width: 1280,
      height: 820,
      maximized: false,
    });
  });
});
