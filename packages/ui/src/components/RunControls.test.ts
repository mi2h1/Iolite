import { describe, expect, it } from 'vitest';
import { claudeChoices, modelLabel } from './RunControls.tsx';

const catalog = [
  { value: 'opus', displayName: 'Opus 5.6', resolvedModel: 'claude-opus-5-6' },
  { value: 'haiku', displayName: 'Haiku 5.5', resolvedModel: 'claude-haiku-5-5' },
  { value: 'novel', displayName: 'Novel 1', resolvedModel: 'claude-novel-1' },
  { value: 'claude-opus-5-5', displayName: 'Opus 5.5', resolvedModel: 'claude-opus-5-5' },
];

describe('Claude Code のモデルの選択肢', () => {
  it('呼び名は最新の版の名前で出し、新しい呼び名も足す。版を固定するものは別にする', () => {
    const { main, others } = claudeChoices(catalog, 'opus');
    expect(main.map((m) => m.value)).toEqual(['opus', 'fable', 'sonnet', 'haiku', 'novel']);
    expect(main[0]?.label).toBe('Opus 5.6');
    expect(others.map((m) => m.value)).toEqual(['claude-opus-5-6', 'claude-haiku-5-5', 'claude-novel-1', 'claude-opus-5-5']);
  });

  it('一覧から消えた版を選んでいても、読みやすい名前で出す', () => {
    expect(claudeChoices(catalog, 'claude-opus-4-6').others.at(-1)).toMatchObject({ value: 'claude-opus-4-6', label: 'Opus 4.6' });
    expect(modelLabel('claude-haiku-4-5-20251001')).toBe('Haiku 4.5');
    expect(modelLabel('claude-sonnet-5')).toBe('Sonnet 5');
  });
});
