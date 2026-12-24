import { describe, expect, it } from 'vitest';
import { pick, readQuestions, toAnswers, writeOther } from './questions.ts';

const input = {
  questions: [
    { question: '反映しますか？', header: '本番', multiSelect: false, options: [{ label: '反映する (Recommended)', description: '説明' }, { label: '待つ' }] },
    { question: '果物は？', multiSelect: true, options: [{ label: 'りんご' }, { label: 'みかん' }, { label: 'ぶどう' }] },
  ],
};

describe('Claude からの質問', () => {
  const [one, many] = readQuestions(input)!;

  it('読み取り、推奨の印は文字から分ける', () => {
    expect(one).toMatchObject({ question: '反映しますか？', header: '本番', multiSelect: false });
    expect(one!.options[0]).toMatchObject({ label: '反映する (Recommended)', text: '反映する', recommended: true, description: '説明' });
    expect(one!.options[1]).toMatchObject({ text: '待つ', recommended: false });
  });
  it('形が違えば読まない', () => {
    for (const v of [undefined, 'x', {}, { questions: [] }, { questions: [{ options: [] }] }]) expect(readQuestions(v)).toBeUndefined();
  });
  it('すべて答えるまでは返さず、元のラベルのまま返す', () => {
    const a = pick(one!, undefined, '反映する (Recommended)');
    expect(toAnswers([one!, many!], [a, undefined])).toBeUndefined();
    const b = pick(many!, pick(many!, undefined, 'ぶどう'), 'りんご');
    expect(toAnswers([one!, many!], [a, b])).toEqual({ '反映しますか？': '反映する (Recommended)', '果物は？': 'りんご, ぶどう' });
  });
  it('複数選択は付け外しでき、すべて外すと答えていない扱い', () => {
    expect(toAnswers([many!], [pick(many!, pick(many!, undefined, 'りんご'), 'りんご')])).toBeUndefined();
  });
  it('自由入力：単一選択では選択肢と入れ替わり、複数選択では一緒に返す。空なら答えていない', () => {
    const a = writeOther(one!, pick(one!, undefined, '待つ'), ' 夜にする ');
    expect(toAnswers([one!], [a])).toEqual({ '反映しますか？': '夜にする' });
    expect(pick(one!, a, '待つ')).toEqual({ labels: ['待つ'] });
    expect(toAnswers([many!], [writeOther(many!, pick(many!, undefined, 'みかん'), 'もも')])).toEqual({ '果物は？': 'みかん, もも' });
    expect(toAnswers([one!], [writeOther(one!, undefined, ' ')])).toBeUndefined();
  });
});
