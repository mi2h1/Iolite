import { describe, expect, it } from 'vitest';
import { parseModels, parseUsageWindows } from './usage.ts';

describe('利用上限（get_usage）', () => {
  it('5時間・7日の枠の使用率とリセットの時刻を取り出す', () => {
    const windows = parseUsageWindows({
      subscription_type: 'max',
      rate_limits: {
        five_hour: { utilization: 32, utilization_precise: 31.8, resets_at: '2026-12-21T22:30:00+00:00' },
        seven_day: { utilization: 31, resets_at: '2026-12-23T23:00:00+00:00' },
        seven_day_opus: null,
      },
    });
    expect(windows).toEqual([
      { name: 'five_hour', utilization: 0.318, resetsAt: Date.parse('2026-12-21T22:30:00Z') / 1000 },
      { name: 'seven_day', utilization: 0.31, resetsAt: Date.parse('2026-12-23T23:00:00Z') / 1000 },
    ]);
    expect(parseUsageWindows({ rate_limits_available: false })).toEqual([]);
  });
});

describe('モデルの一覧（初期化の返事）', () => {
  it('表示名と実際のモデルの名前を取り出し、「既定」は除く', () => {
    expect(
      parseModels({
        models: [
          { value: 'default', displayName: 'Default (recommended)', resolvedModel: 'claude-opus-5-5' },
          { value: 'opus', displayName: 'Opus 5.5', resolvedModel: 'claude-opus-5-5' },
          { value: 'haiku', displayName: 'Haiku 5.5' },
          { value: 3 },
        ],
      }),
    ).toEqual([
      { value: 'opus', displayName: 'Opus 5.5', resolvedModel: 'claude-opus-5-5' },
      { value: 'haiku', displayName: 'Haiku 5.5' },
    ]);
  });
});
