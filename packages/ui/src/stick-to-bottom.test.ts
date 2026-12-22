import { describe, expect, it } from 'vitest';
import { keepsSticking, withPosition } from './stick-to-bottom.ts';

describe('会話を一番下に保つ', () => {
  it('上へ動かしたときだけやめ、下へ送っている途中で会話が伸びてもやめない', () => {
    // 下へ送った知らせが届く前に、会話が伸びた
    expect(keepsSticking(true, { from: 0, to: 900, distance: 400 })).toBe(true);
    expect(keepsSticking(true, { from: 900, to: 850, distance: 50 })).toBe(false);
    expect(keepsSticking(false, { from: 100, to: 300, distance: 500 })).toBe(false);
    expect(keepsSticking(false, { from: 800, to: 870, distance: 30 })).toBe(true);
    // 会話が縮んで位置が詰まっただけ
    expect(keepsSticking(true, { from: 900, to: 700, distance: 0 })).toBe(true);
  });

  it('読んでいた位置を覚え、一番下なら忘れ、増えすぎたら古いものから忘れる', () => {
    const one = withPosition({}, 'a', { user: 2, offset: 30 });
    expect(withPosition(one, 'b', { user: 0, offset: 0 })).toEqual({ a: { user: 2, offset: 30 }, b: { user: 0, offset: 0 } });
    expect(withPosition(one, 'a', undefined)).toEqual({});
    let all = one;
    for (let i = 0; i < 200; i++) all = withPosition(all, `t${i}`, { user: 0, offset: i });
    expect(Object.keys(all)).toHaveLength(200);
    expect(all['a']).toBeUndefined();
  });
});
