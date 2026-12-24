import { describe, expect, it } from 'vitest';
import { toDecision } from './api.ts';

describe('toDecision', () => {
  it('質問への答えは、文字だけのものを通す', () => {
    expect(toDecision({ behavior: 'allow', answers: { '色は？': '赤' }, extra: 1 })).toEqual({ behavior: 'allow', answers: { '色は？': '赤' } });
    expect(toDecision({ behavior: 'allow', answers: { '色は？': 1 } })).toBeUndefined();
    expect(toDecision({ behavior: 'allow', answers: 'x' })).toBeUndefined();
  });
});
