import { CloudOff, Lock, LockOpen } from 'lucide-react';
import type { LockView } from '../client.ts';
import { relativeTime } from '../format.ts';

/** 書き込めるロックの状態か */
export const lockWritable = (lock: LockView | undefined) =>
  // checking（同期とロックの確認中）も書ける扱い。送ったものは、確認が終わってから送られる
  !lock || lock.state === 'mine' || lock.state === 'offline' || lock.state === 'disabled' || lock.state === 'checking';

export interface LockBannerProps {
  lock?: LockView;
  working: boolean;
  onRefresh(): void;
  onTakeOver(): void;
}

/** 使用中・オフラインの帯（ロックを持っていて同期できているときは出さない） */
export function LockBanner({ lock, working, onRefresh, onTakeOver }: LockBannerProps) {
  if (!lock || lock.state === 'mine' || lock.state === 'disabled' || lock.state === 'checking') return null;

  if (lock.state === 'offline') {
    return (
      <div className="banner info" role="status">
        <CloudOff />
        <div>
          <strong>オフライン</strong>
          <small>GitHub と同期できません。変更はこの端末に保存し、接続後に同期します。</small>
        </div>
        <span className="spacer" />
        <button type="button" className="btn" onClick={onRefresh} disabled={working}>
          更新
        </button>
      </div>
    );
  }

  if (lock.state === 'other') {
    return (
      <div className="banner warn" role="status">
        <Lock />
        <div>
          <strong>{lock.lock.deviceName} で編集中</strong>
          <small>
            最終操作 {relativeTime(lock.lock.heartbeatAt)}。閲覧のみ。
            {lock.stale ? '' : '10分以上操作がなければ編集を引き継げます。'}
          </small>
        </div>
        <span className="spacer" />
        <button type="button" className="btn" onClick={onRefresh} disabled={working}>
          更新
        </button>
        {lock.stale && (
          <button type="button" className="btn primary" onClick={onTakeOver} disabled={working}>
            編集を引き継ぐ
          </button>
        )}
      </div>
    );
  }

  // だれも編集していない（ほかの端末が編集を終えた）
  return (
    <div className="banner info" role="status">
      <LockOpen />
      <div>
        <strong>編集できます</strong>
        <small>ほかの端末での編集が終わりました。</small>
      </div>
      <span className="spacer" />
      <button type="button" className="btn primary" onClick={onRefresh} disabled={working}>
        編集を始める
      </button>
    </div>
  );
}
