/**
 * 端末間の受け渡しとロック（引継書 5.7）。
 * - ロックはプロジェクト単位。セーブデータの `.iolite/lock.json` に置く
 * - 取得は「push に成功したら取得」。ぶつかったら取り込んで判定し直す（lock.json はリモート側が正）
 * - 生存時刻（heartbeatAt）は60秒ごとに書き換え、push は定期保存にまとめる
 * - 生存時刻が10分以上古いロックは、確認のうえで引き取れる
 */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { PushResult, StateStore } from '../store/state-store.ts';

export const LOCK_FILE = 'lock.json';
export const DEFAULT_STALE_MS = 10 * 60 * 1000;

/** この端末 */
export interface DeviceInfo {
  id: string;
  name: string;
}

/** lock.json */
export interface LockInfo {
  deviceId: string;
  deviceName: string;
  acquiredAt: string;
  heartbeatAt: string;
}

export type LockStatus =
  /** この端末が持っている */
  | { state: 'mine'; lock: LockInfo }
  /** ほかの端末が持っている。stale なら引き取れる */
  | { state: 'other'; lock: LockInfo; stale: boolean }
  /** だれも持っていない */
  | { state: 'free' };

/** 端末名：Mac のホスト名の末尾に付く .local は外す */
export const deviceName = (hostname: string) => hostname.replace(/\.local$/i, '');

/** 端末 ID を読む。なければ作って保存する（端末ローカルのファイル） */
export async function loadOrCreateDevice(file: string): Promise<DeviceInfo> {
  try {
    const data = JSON.parse(await readFile(file, 'utf8')) as Partial<DeviceInfo>;
    if (typeof data.id === 'string' && data.id) return { id: data.id, name: deviceName(data.name || os.hostname()) };
  } catch {
    // ないときは作る
  }
  const device = { id: randomUUID(), name: deviceName(os.hostname()) };
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(device, null, 2), 'utf8');
  return device;
}

export interface ProjectSyncOptions {
  /** 生存時刻がこれより古いロックは引き取れる（ミリ秒） */
  staleMs?: number;
  /** 今の時刻（テスト用） */
  now?: () => Date;
}

export class ProjectSync {
  readonly store: StateStore;
  readonly device: DeviceInfo;
  readonly #staleMs: number;
  readonly #now: () => Date;
  #updated = false;

  constructor(store: StateStore, device: DeviceInfo, options: ProjectSyncOptions = {}) {
    this.store = store;
    this.device = device;
    this.#staleMs = options.staleMs ?? DEFAULT_STALE_MS;
    this.#now = options.now ?? (() => new Date());
  }

  /** 手元の lock.json から状態を判定する（取り込みはしない） */
  async status(): Promise<LockStatus> {
    const lock = await this.store.readJson<LockInfo>(LOCK_FILE);
    if (!lock?.deviceId) return { state: 'free' };
    if (lock.deviceId === this.device.id) return { state: 'mine', lock };
    const age = this.#now().getTime() - new Date(lock.heartbeatAt).getTime();
    return { state: 'other', lock, stale: !(age < this.#staleMs) };
  }

  /** リモートを取り込んでから状態を判定する */
  async inspect(): Promise<LockStatus> {
    await this.store.commit('Iolite：自動保存');
    if ((await this.store.pull()) === 'updated') this.#updated = true;
    return this.status();
  }

  /** 前に聞かれてから、ほかの端末の変更を取り込んだか（聞いたら忘れる） */
  takeUpdated(): boolean {
    const updated = this.#updated;
    this.#updated = false;
    return updated;
  }

  /**
   * ロックを取る。ほかの端末が持っていて新しければ取らずにその状態を返す。
   * takeOver なら古いロックを引き取る（新しいロックは引き取らない）。
   */
  async acquire(options: { takeOver?: boolean } = {}): Promise<LockStatus> {
    const before = await this.inspect();
    if (before.state === 'mine') return before;
    if (before.state === 'other' && !(before.stale && options.takeOver)) return before;

    const now = this.#now().toISOString();
    const lock: LockInfo = { deviceId: this.device.id, deviceName: this.device.name, acquiredAt: now, heartbeatAt: now };
    await this.store.writeJson(LOCK_FILE, lock);
    const message =
      before.state === 'other' ? `Iolite：${before.lock.deviceName} からロックを引き取り` : `Iolite：ロックを取得（${this.device.name}）`;
    await this.store.commit(message);
    // 先を越されていたら取り込み直し（lock.json はリモート側が正）、送り直す
    await this.store.push();
    return this.status();
  }

  /** 生存時刻を書き換える（push は定期保存にまとめる）。ロックを持っていなければ何もしない */
  async heartbeat(): Promise<boolean> {
    const current = await this.status();
    if (current.state !== 'mine') return false;
    await this.store.writeJson(LOCK_FILE, { ...current.lock, heartbeatAt: this.#now().toISOString() });
    return true;
  }

  /**
   * 保存する（commit・push）。送ったあとのロックの状態も返す。
   * ほかの端末に引き取られていれば state は other になる（以降は書き込まない）。
   */
  async save(message = 'Iolite：自動保存'): Promise<{ committed: boolean; push: PushResult; lock: LockStatus }> {
    const committed = await this.store.commit(message);
    const push = await this.store.push();
    return { committed, push, lock: await this.status() };
  }

  /** 保存してからロックを手放す（終了時・スリープ前） */
  async release(): Promise<void> {
    const current = await this.status();
    if (current.state === 'mine') await this.store.remove(LOCK_FILE);
    await this.store.commit(`Iolite：ロックを手放す（${this.device.name}）`);
    await this.store.push();
  }
}
