import { describe, expect, it } from 'vitest';
import { parseUsageWindows } from './usage.ts';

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
