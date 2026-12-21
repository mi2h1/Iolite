import { describe, expect, it } from 'vitest';
import { formInputScript, locateScript, parseKeyCombo, readPageScript } from './preview-scripts.ts';

describe('ブラウザペインのキーとページの中の処理', () => {
  it('キーの組み合わせを、キーと修飾キーに分ける（よく使う名前はそろえる）', () => {
    expect(parseKeyCombo('ctrl+a')).toEqual({ key: 'a', modifiers: ['control'] });
    expect(parseKeyCombo('Ctrl+Shift+Tab')).toEqual({ key: 'Tab', modifiers: ['control', 'shift'] });
    expect(parseKeyCombo('cmd+Enter')).toEqual({ key: 'Enter', modifiers: ['meta'] });
    expect(parseKeyCombo('ArrowDown')).toEqual({ key: 'Down', modifiers: [] });
    expect(parseKeyCombo('esc')).toEqual({ key: 'Escape', modifiers: [] });
    // 修飾キーの名前だけなら、そのキーを押す
    expect(parseKeyCombo('shift')).toEqual({ key: 'shift', modifiers: [] });
  });

  it('ページに渡す値は JSON として埋め込む（文字列を閉じて抜け出せない）', () => {
    const evil = "'); alert(1); ('";
    for (const script of [
      locateScript({ selector: evil }),
      formInputScript({ ref: evil }, evil),
      readPageScript({ filter: 'all', query: evil, maxChars: 10 }),
    ]) {
      expect(script).toContain(JSON.stringify(evil));
      // JavaScript として正しく読める
      expect(() => new Function(`return ${script}`)).not.toThrow();
    }
  });
});
