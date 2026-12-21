import { describe, expect, it } from 'vitest';
import { applyPlanUpdate, formatPlan, parsePlan, type Plan } from './plan.ts';

const now = '2026-12-22T00:00:00Z';
const ok = (r: Plan | { error: string }): Plan => {
  if ('error' in r) throw new Error(r.error);
  return r;
};

describe('やることリスト', () => {
  it('手順を立てると、最初の手順が進行中になる', () => {
    const plan = ok(applyPlanUpdate(undefined, { items: [{ content: '調べる' }, { content: '直す' }, { content: '確かめる' }] }, now));
    expect(plan.items.map((i) => i.status)).toEqual(['in_progress', 'pending', 'pending']);
    expect(formatPlan(plan)).toBe('1. [>] 調べる\n2. [ ] 直す\n3. [ ] 確かめる');
  });

  it('advance で進め、done・start で番号を指して変える', () => {
    let plan = ok(applyPlanUpdate(undefined, { items: [{ content: 'a' }, { content: 'b' }, { content: 'c' }] }, now));
    plan = ok(applyPlanUpdate(plan, { advance: true }, now));
    expect(plan.items.map((i) => i.status)).toEqual(['completed', 'in_progress', 'pending']);
    plan = ok(applyPlanUpdate(plan, { done: [2], start: 3 }, now));
    expect(plan.items.map((i) => i.status)).toEqual(['completed', 'completed', 'in_progress']);
    plan = ok(applyPlanUpdate(plan, { advance: true }, now));
    expect(plan.items.every((i) => i.status === 'completed')).toBe(true);
  });

  it('手順がないのに進めようとしたり、ない番号を指したりすると断る', () => {
    expect(applyPlanUpdate(undefined, { advance: true }, now)).toMatchObject({ error: expect.stringContaining('まだ手順') });
    const plan = ok(applyPlanUpdate(undefined, { items: [{ content: 'a' }] }, now));
    expect(applyPlanUpdate(plan, { done: [5] }, now)).toMatchObject({ error: expect.stringContaining('手順 5') });
  });

  it('保存されたものを確かめて読む（形の違うものは捨てる）', () => {
    expect(parsePlan({ items: [{ content: 'a', status: 'completed' }, { content: '', status: 'pending' }, 3], updatedAt: now })).toEqual({
      items: [{ content: 'a', status: 'completed' }],
      updatedAt: now,
    });
    expect(parsePlan('x')).toBeUndefined();
  });
});
