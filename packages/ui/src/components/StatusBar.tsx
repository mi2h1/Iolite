import type { ContextUsage } from '@iolite/engine';
import type { RateLimitWindow } from '../client.ts';
import { percent, windowName } from '../format.ts';

export interface StatusBarProps {
  context?: ContextUsage;
  /** セッションを入れ替えるしきい値（表示用） */
  swapThreshold: number;
  rateLimits: RateLimitWindow[];
  runtimeLabel: string;
}

export function StatusBar({ context, swapThreshold, rateLimits, runtimeLabel }: StatusBarProps) {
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
      <span className="muted">{runtimeLabel}</span>
    </footer>
  );
}
