import { describe, expect, it } from 'vitest';
import { syncLook } from './SideFooter.tsx';

const at = '2026-12-22T06:44:00.000Z';
const mine = { state: 'mine' as const, lock: { deviceId: 'a', deviceName: 'pc', acquiredAt: at, heartbeatAt: at } };

describe('保存状況の見せ方', () => {
  it('保存済みなら時刻だけ、変更があれば同期待ち、失敗とオフラインは未同期と分かる', () => {
    const saved = syncLook(mine, undefined, false);
    expect(saved.icon).toBe('saved');
    expect(saved.text).toMatch(/^\d{1,2}:\d{2}$/);
    expect(syncLook(mine, { type: 'sync', state: 'saved', at }, true)).toMatchObject({ icon: 'waiting', text: '同期待ち' });
    expect(syncLook(mine, { type: 'sync', state: 'saving', at }, true).icon).toBe('working');
    expect(syncLook(mine, { type: 'sync', state: 'error', at, message: 'x' }, true)).toMatchObject({ icon: 'failed', text: '未同期' });
    expect(syncLook({ state: 'offline', message: 'x' }, undefined, false).text).toContain('未同期');
    expect(syncLook({ ...mine, state: 'other', stale: false }, undefined, false)).toMatchObject({ icon: 'other', text: '閲覧のみ' });
  });
});
