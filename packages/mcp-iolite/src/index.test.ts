import { describe, expect, it } from 'vitest';
import { PLANNED_TOOLS } from './index.ts';

describe('PLANNED_TOOLS', () => {
  it('道具の名前に重複がない', () => {
    expect(new Set(PLANNED_TOOLS).size).toBe(PLANNED_TOOLS.length);
  });
});
