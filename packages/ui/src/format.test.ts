import { describe, expect, it } from 'vitest';
import { contextTone, usageTone } from './format.ts';

describe('上限が近いときの色', () => {
  it('80% で黄、95% で赤。コンテキストは切り替えの線までの進み具合で決める', () => {
    expect([usageTone(0.5), usageTone(0.8), usageTone(0.95)]).toEqual(['', 'warn', 'danger']);
    expect([contextTone(0.2, 0.4), contextTone(0.33, 0.4), contextTone(0.39, 0.4)]).toEqual(['', 'warn', 'danger']);
  });
});
