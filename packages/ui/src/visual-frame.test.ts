import { describe, expect, it } from 'vitest';
import { MAX_PROMPT, readFromFrame, readVisual, VISUAL_CSP } from './visual-frame.ts';

describe('図の読み取り', () => {
  it('その場の入力も、記録の JSON 文字列も読む', () => {
    const v = { title: '案', html: '<p>a</p>' };
    expect(readVisual(v)).toEqual(v);
    expect(readVisual(JSON.stringify(v))).toEqual(v);
    expect(readVisual({ html: '<p>a</p>' })).toEqual({ title: '図', html: '<p>a</p>' });
  });
  it('途中で切れた記録や、中身のないものは読まない', () => {
    for (const v of ['{"title":"案","html":"<p', {}, { html: ' ' }, undefined, null]) expect(readVisual(v)).toBeUndefined();
  });
});

describe('枠からの知らせ', () => {
  it('決まった形だけを受け取り、長い文は切る', () => {
    expect(readFromFrame({ type: 'height', height: 120 })).toEqual({ type: 'height', height: 120 });
    expect(readFromFrame({ type: 'prompt', text: ` A案${'あ'.repeat(5000)}` })).toMatchObject({ type: 'prompt' });
    expect((readFromFrame({ type: 'prompt', text: 'あ'.repeat(5000) }) as { text: string }).text).toHaveLength(MAX_PROMPT);
    for (const v of [null, 'x', { type: 'height', height: Infinity }, { type: 'prompt', text: ' ' }, { type: 'other' }]) expect(readFromFrame(v)).toBeUndefined();
  });
  it('枠の中では通信を許さない', () => {
    expect(VISUAL_CSP).toContain("default-src 'none'");
    expect(VISUAL_CSP).not.toMatch(/https?:|connect-src|allow-same-origin/);
  });
});
