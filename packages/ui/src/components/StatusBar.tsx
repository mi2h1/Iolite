import type { ContextUsage } from '@iolite/engine';
import type { HostProjectEvent, LockView, RateLimitWindow } from '../client.ts';
import { percent, windowName } from '../format.ts';

type SyncEvent = Extract<HostProjectEvent['event'], { type: 'sync' }>;

export interface StatusBarProps {
  context?: ContextUsage;
  /** セッションを入れ替えるしきい値（表示用） */
  swapThreshold: number;
  rateLimits: RateLimitWindow[];
  runtimeLabel: string;
  lock?: LockView;
  sync?: SyncEvent;
  /** 今すぐ保存（書き込めないときは undefined） */
  onSaveNow?: () => void;
}

const time = (iso: string) => new Date(iso).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });

function syncText(lock: LockView | undefined, sync: SyncEvent | undefined): { text: string; tone: string; title?: string } {
  if (lock?.state === 'other') return { text: `${lock.lock.deviceName} で使用中`, tone: 'warn' };
  if (lock?.state === 'offline') return { text: 'オフライン（この端末だけ）', tone: 'warn', title: lock.message };
  if (!sync) return { text: lock?.state === 'mine' ? 'ロック取得済み' : '未同期', tone: '' };
  if (sync.state === 'saving') return { text: '保存中…', tone: '' };
  if (sync.state === 'error') return { text: `同期エラー（${time(sync.at)}）`, tone: 'error', title: sync.message };
  return { text: `保存済み ${time(sync.at)}`, tone: '' };
}

export function StatusBar({ context, swapThreshold, rateLimits, runtimeLabel, lock, sync, onSaveNow }: StatusBarProps) {
  const s = syncText(lock, sync);
  return (
    <footer className="status-bar">
      <span title={`この割合を超えるとセッションを入れ替えます（${percent(swapThreshold)}）`}>
        コンテキスト {context ? `${percent(context.ratio)}（${context.used.toLocaleString()}）` : '—'}
      </span>
      {rateLimits.length > 0 && (
        <span title="Claude の利用上限の使用率">
          利用上限 {rateLimits.map((w) => `${windowName(w.name)} ${percent(w.utilization)}`).join(' / ')}
        </span>
      )}
      <span className="spacer" />
      <span className={`sync-state ${s.tone}`} title={s.title}>
        {s.text}
      </span>
      {onSaveNow && (
        <button type="button" className="link-button" onClick={onSaveNow} title="セーブデータを今すぐ GitHub に保存する">
          今すぐ保存
        </button>
      )}
      <span className="muted">{runtimeLabel}</span>
    </footer>
  );
}
