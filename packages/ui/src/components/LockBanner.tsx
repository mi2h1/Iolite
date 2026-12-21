import type { LockView } from '../client.ts';

/** 「〇分前」のような書き方 */
export function sinceText(iso: string, now = Date.now()): string {
  const minutes = Math.floor((now - new Date(iso).getTime()) / 60_000);
  if (minutes < 1) return 'たった今';
  if (minutes < 60) return `${minutes}分前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}時間前`;
  return `${Math.floor(hours / 24)}日前`;
}

/** 書き込めるロックの状態か */
export const lockWritable = (lock: LockView | undefined) =>
  !lock || lock.state === 'mine' || lock.state === 'offline' || lock.state === 'disabled';

export interface LockBannerProps {
  lock?: LockView;
  working: boolean;
  onRefresh(): void;
  onTakeOver(): void;
}

/** 使用中・オフラインのお知らせ（ロックを持っていて同期できているときは出さない） */
export function LockBanner({ lock, working, onRefresh, onTakeOver }: LockBannerProps) {
  if (!lock || lock.state === 'mine' || lock.state === 'disabled') return null;

  let text: string;
  let tone = 'warn';
  if (lock.state === 'other') {
    text = `このプロジェクトは「${lock.lock.deviceName}」で使用中です（最後の動き：${sinceText(lock.lock.heartbeatAt)}）。読むことはできますが、送信はできません。`;
    if (!lock.stale) text += ' 10分以上動きがなければ引き取れます。';
  } else if (lock.state === 'offline') {
    text = 'GitHub と同期できません。この端末だけで作業を続けています（つながったら自動で保存します）。';
    tone = 'info';
  } else {
    text = 'このプロジェクトのロックを取れていません。';
  }

  return (
    <div className={`lock-banner ${tone}`} role="status">
      <span>{text}</span>
      <span className="spacer" />
      <button type="button" className="small" onClick={onRefresh} disabled={working}>
        再確認
      </button>
      {lock.state === 'other' && lock.stale && (
        <button type="button" className="small primary" onClick={onTakeOver} disabled={working}>
          引き取る
        </button>
      )}
    </div>
  );
}
