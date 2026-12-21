import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { git } from '../store/git.ts';
import { StateStore } from '../store/state-store.ts';
import { deviceName, loadOrCreateDevice, ProjectSync } from './project-sync.ts';

// 「GitHub の代わりの bare リポジトリ」と「Windows・Mac に見立てた clone」で試す
const IDENTITY = {
  GIT_AUTHOR_NAME: 'Iolite Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Iolite Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
};
const envBackup: Record<string, string | undefined> = {};
let root = '';
let win: ProjectSync;
let mac: ProjectSync;
/** テストの中の時計 */
let clock = new Date('2026-12-21T10:00:00Z');
const now = () => clock;

beforeAll(async () => {
  for (const [k, v] of Object.entries(IDENTITY)) {
    envBackup[k] = process.env[k];
    process.env[k] = v;
  }
  root = mkdtempSync(path.join(tmpdir(), 'iolite-sync-'));
  const remote = path.join(root, 'remote.git');
  await git(root, ['init', '-q', '--bare', '-b', 'main', remote]);
  const a = path.join(root, 'win');
  await git(root, ['clone', '-q', remote, a]);
  writeFileSync(path.join(a, 'README.md'), '# app\n');
  await git(a, ['add', '.']);
  await git(a, ['commit', '-q', '-m', 'init']);
  await git(a, ['push', '-q', 'origin', 'main']);
  const b = path.join(root, 'mac');
  await git(root, ['clone', '-q', remote, b]);

  win = new ProjectSync(await StateStore.open({ repoPath: a }), { id: 'dev-win', name: 'Windows' }, { now });
  mac = new ProjectSync(await StateStore.open({ repoPath: b }), { id: 'dev-mac', name: 'MacBook' }, { now });
}, 30_000);

afterAll(() => {
  for (const [k, v] of Object.entries(envBackup)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(root, { recursive: true, force: true });
});

describe('ProjectSync', () => {
  it('だれも持っていなければ取得でき、ほかの端末からは使用中に見える', async () => {
    expect(await win.inspect()).toEqual({ state: 'free' });
    const got = await win.acquire();
    expect(got).toMatchObject({ state: 'mine', lock: { deviceName: 'Windows' } });

    const seen = await mac.inspect();
    expect(seen).toMatchObject({ state: 'other', stale: false, lock: { deviceId: 'dev-win' } });
    // 新しいロックは、引き取りを指定しても取れない
    expect(await mac.acquire({ takeOver: true })).toMatchObject({ state: 'other', stale: false });
  });

  it('生存時刻を更新して保存すると、ほかの端末からも新しく見える', async () => {
    clock = new Date('2026-12-21T10:09:00Z');
    expect(await win.heartbeat()).toBe(true);
    await win.store.write('threads/t1/summary.md', 'Windows で作業中');
    const saved = await win.save();
    expect(saved).toMatchObject({ committed: true, push: 'pushed', lock: { state: 'mine' } });

    clock = new Date('2026-12-21T10:15:00Z'); // 生存時刻から6分
    expect(await mac.inspect()).toMatchObject({ state: 'other', stale: false });
    expect(await mac.store.read('threads/t1/summary.md')).toBe('Windows で作業中');
  });

  it('10分以上動きがなければ引き取れ、元の端末は保存したときに失ったと分かる', async () => {
    clock = new Date('2026-12-21T10:30:00Z'); // 生存時刻から21分
    expect(await mac.inspect()).toMatchObject({ state: 'other', stale: true });
    // 引き取りを指定しなければ取らない
    expect(await mac.acquire()).toMatchObject({ state: 'other', stale: true });
    expect(await mac.acquire({ takeOver: true })).toMatchObject({ state: 'mine', lock: { deviceName: 'MacBook' } });

    // Windows はまだ自分が持っているつもりで、生存時刻を書き換えて保存する → ロックはぶつかり、リモート側（Mac）が正
    await win.heartbeat();
    await win.store.write('threads/t1/log.jsonl', '{"turn":1}\n');
    const saved = await win.save();
    expect(saved.push).toBe('pushed');
    expect(saved.lock).toMatchObject({ state: 'other', lock: { deviceName: 'MacBook' } });
    // ロック以外の書き込みは失われない
    expect(await mac.inspect()).toMatchObject({ state: 'mine' });
    expect(await mac.store.read('threads/t1/log.jsonl')).toBe('{"turn":1}\n');
  });

  it('手放すと、ほかの端末が取れる', async () => {
    await mac.release();
    expect(await win.inspect()).toEqual({ state: 'free' });
    expect(await win.acquire()).toMatchObject({ state: 'mine' });
  });

  it('リモートがないリポジトリでも、この端末だけで取れる', async () => {
    const local = path.join(root, 'local-only');
    await git(root, ['init', '-q', '-b', 'main', local]);
    const sync = new ProjectSync(await StateStore.open({ repoPath: local }), { id: 'dev-win', name: 'Windows' }, { now });
    expect(await sync.acquire()).toMatchObject({ state: 'mine' });
    expect((await sync.save()).push).toBe('no-remote');
  });
});

describe('deviceName', () => {
  it('Mac のホスト名の末尾の .local を外す', () => {
    expect(deviceName('MacBook-Pro-7.local')).toBe('MacBook-Pro-7');
    expect(deviceName('mi2h')).toBe('mi2h');
  });
});

describe('loadOrCreateDevice', () => {
  it('なければ作り、次からは同じ ID を返す', async () => {
    const file = path.join(root, 'device', 'device.json');
    const first = await loadOrCreateDevice(file);
    expect(first.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(await loadOrCreateDevice(file)).toEqual(first);
  });
});
