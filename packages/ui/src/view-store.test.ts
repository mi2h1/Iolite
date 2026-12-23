import { afterEach, describe, expect, it, vi } from 'vitest';
import { initViewStore, viewStore } from './view-store.ts';

function fakeLocalStorage(data: Record<string, string>) {
  const m = new Map(Object.entries(data));
  vi.stubGlobal('localStorage', {
    get length() {
      return m.size;
    },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => m.set(k, v),
  });
  return m;
}
afterEach(() => {
  initViewStore(undefined);
  vi.unstubAllGlobals();
});

describe('viewStore', () => {
  it('以前の localStorage の中身を、まだ無いものだけ引き継ぐ', () => {
    fakeLocalStorage({ 'iolite.compactThreads': '1', 'iolite.sideWidth': '200', other: 'x' });
    const set = vi.fn();
    initViewStore({ initial: { 'iolite.sideWidth': '300' }, set });
    expect(viewStore.getItem('iolite.compactThreads')).toBe('1');
    expect(viewStore.getItem('iolite.sideWidth')).toBe('300');
    expect(set.mock.calls).toEqual([['iolite.compactThreads', '1']]);
  });

  it('変わったときだけ書く。渡されない環境では localStorage を使う', () => {
    const local = fakeLocalStorage({});
    const set = vi.fn();
    initViewStore({ initial: {}, set });
    viewStore.setItem('iolite.a', '1');
    viewStore.setItem('iolite.a', '1');
    expect(set).toHaveBeenCalledTimes(1);
    expect(local.size).toBe(0);
    initViewStore(undefined);
    viewStore.setItem('iolite.a', '2');
    expect(local.get('iolite.a')).toBe('2');
  });
});
