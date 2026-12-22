import { describe, expect, it } from 'vitest';
import { applyRule, notesSection, noteSections, parseProposals, readNotes, ruleLimitProblem, rulesSection } from './rules.ts';

describe('決まり', () => {
  it('1行ずつ足し、置き換え、同じものと見つからない行は断る', () => {
    const one = applyRule(undefined, { rule: '返答は日本語' });
    expect(one).toBe('- 返答は日本語\n');
    const two = applyRule(one, { rule: '- 反映は\n言われたときだけ' });
    expect(two).toBe('- 返答は日本語\n- 反映は 言われたときだけ\n');
    expect(applyRule(one, { rule: '返答は英語', replaces: '返答は日本語' })).toBe('- 返答は英語\n');
    expect(() => applyRule(one, { rule: '* 返答は日本語' })).toThrow('同じ決まり');
    expect(() => applyRule(one, { rule: 'x', replaces: 'ない行' })).toThrow('見つかりません');
  });

  it('長すぎれば断り、何もなければ引き継ぎに出さない', () => {
    expect(ruleLimitProblem('common', 'あ'.repeat(1000))).toBeUndefined();
    expect(ruleLimitProblem('common', 'あ'.repeat(1001))).toContain('1001字');
    expect(rulesSection({})).toBe('');
    expect(rulesSection({ common: '- a' })).toContain('共通ルール');
  });

  it('保存された提案のうち、形の合わないものは捨てる', () => {
    const ok = { id: 'r-1', scope: 'common', rule: 'a', threadId: 't', at: '2026-12-22' };
    expect(parseProposals([ok, { ...ok, scope: 'x' }, null, 'a'])).toEqual([ok]);
    expect(parseProposals({})).toEqual([]);
  });
});

describe('資料', () => {
  const long = `<!-- begin -->\n## メモリー\n\n### 反映の手順\n\n- 版を上げる\n${'あ'.repeat(1600)}\n### 麻雀\n\n牌の図\n\`\`\`\n# これは見出しではない\n\`\`\``;
  it('短ければ全部、長ければ見出しと書き出しだけを渡す', () => {
    expect(notesSection('短いメモ')).toContain('短いメモ');
    const s = notesSection(long);
    expect(s).toContain('- 反映の手順（');
    expect(s).toContain('版を上げる');
    expect(s.length).toBeLessThan(400);
    expect(notesSection('<!-- x -->')).toBe('');
  });

  it('見出しか文字で探して読む', () => {
    expect(noteSections(long).map((s) => s.title)).toEqual(['反映の手順', '麻雀']);
    expect(readNotes(long, '麻雀')).toContain('これは見出しではない');
    expect(readNotes(long, '牌')).toContain('# 麻雀');
    expect(readNotes(long, 'ない言葉')).toContain('反映の手順、麻雀');
    expect(readNotes(undefined, 'a')).toBe('資料はありません');
  });
});
