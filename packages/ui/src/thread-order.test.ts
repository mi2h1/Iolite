import { describe, expect, it } from 'vitest';
import { moveInOrder, sortByOrder } from './thread-order.ts';

const rows = (...ids: string[]) => ids.map((id) => ({ id }));
const idsOf = (list: { id: string }[]) => list.map((r) => r.id).join('');

describe('スレッドの並び', () => {
  it('覚えていなければ、元の順のまま', () => {
    expect(idsOf(sortByOrder(rows('c', 'b', 'a'), undefined))).toBe('cba');
  });
  it('覚えた順に並べ、あとから増えたものは元の順で上に出す。消えたものは無視する', () => {
    expect(idsOf(sortByOrder(rows('e', 'd', 'c', 'b', 'a'), ['a', 'x', 'c', 'b']))).toBe('edacb');
  });
  it('前と後ろへ移せる', () => {
    expect(moveInOrder(['a', 'b', 'c'], 'c', 'a', false).join('')).toBe('cab');
    expect(moveInOrder(['a', 'b', 'c'], 'a', 'b', true).join('')).toBe('bac');
  });
  it('自分自身や、ないものへは移さない', () => {
    expect(moveInOrder(['a', 'b'], 'a', 'a', true).join('')).toBe('ab');
    expect(moveInOrder(['a', 'b'], 'a', 'x', true).join('')).toBe('ab');
  });
});
