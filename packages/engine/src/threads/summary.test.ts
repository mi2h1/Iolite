import { describe, expect, it } from 'vitest';
import { emptySummary, mergeSummary, parseSummary, renderSummary, validateSummary } from './summary.ts';

const sample = [
  'ステップ4のセッション管理を実装中',
  '',
  '## 目的',
  'セッションを短く使い捨てる',
  '',
  '## 決定事項',
  '- CLI を直接起動する',
  '- 入れ替えは 40%',
  '',
  '## 進捗',
  '要約の書式まで',
  '',
  '## 次にやること',
  '再開パケット',
  '',
  '## 未解決',
  '（なし）',
  '',
].join('\n');

describe('要約の書式', () => {
  it('読んで書き戻すと同じになる', () => {
    const s = parseSummary(sample);
    expect(s.now).toBe('ステップ4のセッション管理を実装中');
    expect(s.sections['決定事項']).toBe('- CLI を直接起動する\n- 入れ替えは 40%');
    expect(renderSummary(s)).toBe(sample);
  });

  it('知らない見出しは捨て、CRLF でも読める', () => {
    const s = parseSummary('作業中\r\n\r\n## 雑談\r\nどうでもいい\r\n## 進捗\r\n半分\r\n');
    expect(s.sections['進捗']).toBe('半分');
    expect(renderSummary(s)).not.toContain('雑談');
  });

  it('変わった項目だけ差し替える', () => {
    const s = parseSummary(sample);
    const next = mergeSummary(s, { now: '再開パケットを実装中', sections: { 進捗: '書式と MCP まで' } });
    expect(next.now).toBe('再開パケットを実装中');
    expect(next.sections['進捗']).toBe('書式と MCP まで');
    expect(next.sections['決定事項']).toBe(s.sections['決定事項']);
    expect(s.sections['進捗']).toBe('要約の書式まで'); // 元は変えない
  });

  it('1行目が空・複数行・長すぎるときは問題を返す', () => {
    expect(validateSummary(emptySummary())).toEqual(['「今やっていること」（1行目）が空です']);
    expect(validateSummary({ ...emptySummary(), now: 'a\nb' })).toEqual(['「今やっていること」は1行にしてください']);
    const long = mergeSummary(emptySummary(), { now: '作業中', sections: { 進捗: 'あ'.repeat(2000) } });
    expect(validateSummary(long)[0]).toMatch(/長すぎます/);
    expect(validateSummary(parseSummary(sample))).toEqual([]);
  });
});
