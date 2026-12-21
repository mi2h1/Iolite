import { AlertCircle, ArrowUpCircle, Check, Cloud, CloudOff, Gauge, Laptop, Lock, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { AgentAuthStatus, HostProjectEvent, LockView, RateLimitWindow, UpdateState } from '../client.ts';
import { AgentIcon } from './AgentIcon.tsx';
import { clockTime, percent, remainingText, resetText, usageTone, windowElapsed, windowLabel } from '../format.ts';

type SyncEvent = Extract<HostProjectEvent['event'], { type: 'sync' }>;

export interface StatusBarProps {
  lock?: LockView;
  sync?: SyncEvent;
  rateLimits: RateLimitWindow[];
  /** 利用上限の詳細を開いた（そのときに取り直す） */
  onOpenLimits?: () => void;
  /** 保存（書き込めないときは undefined） */
  onSaveNow?: () => void;
  /** Claude Code CLI のログイン状態（取れない環境では undefined） */
  agent?: AgentAuthStatus;
  /** ログインを始める（アプリ内のターミナルで） */
  onLogin?: () => void;
  /** アプリの更新の状態 */
  update?: UpdateState;
  /** 「最新版です」も出す（メニューから確かめた直後） */
  showLatest?: boolean;
  /** 再起動して更新を当てる */
  onInstallUpdate?: () => void;
}

function UpdateItem({ update, showLatest, onInstall }: { update?: UpdateState; showLatest?: boolean; onInstall?: () => void }) {
  if (!update) return null;
  switch (update.state) {
    case 'downloading':
      return (
        <span className="it muted" title={`v${update.version} を準備中`}>
          <RefreshCw className="s spin-icon" />
          更新を準備中 {update.percent}%
        </span>
      );
    case 'ready':
      return (
        <button
          type="button"
          className="it update"
          onClick={onInstall}
          title={`v${update.version} に更新します。押さなければ、次に終了したときに当たります`}
        >
          <ArrowUpCircle className="s" />
          再起動して更新（v{update.version}）
        </button>
      );
    case 'error':
      return showLatest ? (
        <span className="it warn" title={update.message}>
          <AlertCircle className="s" />
          更新を確認できません
        </span>
      ) : null;
    case 'checking':
      return showLatest ? (
        <span className="it muted">
          <RefreshCw className="s spin-icon" />
          更新を確認中
        </span>
      ) : null;
    case 'latest':
      return showLatest ? (
        <span className="it muted">
          <Check className="s" />
          最新版（v{update.version}）
        </span>
      ) : null;
    case 'unavailable':
      return showLatest ? <span className="it muted">{update.message}</span> : null;
    default:
      return null;
  }
}

function AgentItem({ agent, onLogin }: { agent?: AgentAuthStatus; onLogin?: () => void }) {
  if (!agent) return null;
  if (!agent.installed) {
    return (
      <span className="it warn" title="Claude Code の CLI をインストールしてください">
        <AgentIcon />
        未インストール
      </span>
    );
  }
  if (!agent.loggedIn) {
    return (
      <button type="button" className="it warn" onClick={onLogin} title={agent.error ?? '押すとログインを開始'}>
        <AgentIcon />
        未ログイン
      </button>
    );
  }
  return (
    <span
      className="it"
      title={`Claude Code（${agent.authMethod === 'claude.ai' ? 'サブスクリプションでログイン中' : (agent.authMethod ?? 'ログイン中')}）`}
    >
      <AgentIcon />
      {agent.plan ?? 'ログイン中'}
    </span>
  );
}

/** 1分ごとに描き直す（「〇分前」や時間の進みのため） */
function useMinuteTick(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

function SyncItem({ lock, sync, onSaveNow }: Pick<StatusBarProps, 'lock' | 'sync' | 'onSaveNow'>) {
  if (lock?.state === 'other') {
    return (
      <span className="it warn">
        <Lock className="s" />
        {lock.lock.deviceName} で編集中（閲覧のみ）
      </span>
    );
  }
  if (lock?.state === 'offline') {
    return (
      <span className="it warn" title={lock.message}>
        <CloudOff className="s" />
        オフライン
      </span>
    );
  }
  if (lock?.state === 'checking') {
    return (
      <span className="it muted" title="GitHub と同期して、編集の権利を確かめています">
        <RefreshCw className="s spin-icon" />
        同期中
      </span>
    );
  }
  let icon = <Cloud className="s" />;
  let text = '未保存';
  let tone = '';
  let title = '保存（GitHub に送信）';
  if (sync?.state === 'saving') {
    icon = <RefreshCw className="s" />;
    text = '保存中';
  } else if (sync?.state === 'error') {
    icon = <AlertCircle className="s" />;
    text = '保存に失敗';
    tone = 'err';
    title = sync.message ?? title;
  } else if (sync?.state === 'saved') {
    icon = <Check className="s" />;
    text = `保存済み ${clockTime(new Date(sync.at))}`;
    tone = 'ok';
  }
  if (!onSaveNow) {
    return (
      <span className={`it ${tone}`} title={title}>
        {icon}
        {text}
      </span>
    );
  }
  return (
    <button type="button" className={`it ${tone}`} onClick={onSaveNow} title={`${title}（押すと保存）`}>
      {icon}
      {text}
    </button>
  );
}

function LimitBar({ w, now, big = false }: { w: RateLimitWindow; now: number; big?: boolean }) {
  const elapsed = windowElapsed(w.name, w.resetsAt, now);
  return (
    <span className={`bar${big ? ' big' : ''} ${usageTone(w.utilization)}`}>
      <i style={{ width: `${Math.min(w.utilization, 1) * 100}%` }} />
      {elapsed !== undefined && <b style={{ left: `${elapsed * 100}%` }} />}
    </span>
  );
}

function LimitsPopover({ windows, now }: { windows: RateLimitWindow[]; now: number }) {
  return (
    <div className="pop from-status" role="dialog" aria-label="利用上限">
      <section>
        <h4>
          <Gauge className="s" />
          利用上限
          {/* 凡例は見出しの行の右端に置く */}
          <span className="legend">
            <span>
              <i className="lf" />
              使用量
            </span>
            <span>
              <i className="lm" />
              時間の経過
            </span>
          </span>
        </h4>
        {windows.map((w) => (
          <div className="lim" key={w.name}>
            <div className="meter-top">
              <strong className={`num tone ${usageTone(w.utilization)}`}>{percent(w.utilization)}</strong>
              <span className="sub">{windowLabel(w.name)}の枠</span>
              {w.resetsAt && (
                <span className="r num">
                  {resetText(w.resetsAt)} にリセット（あと {remainingText(w.resetsAt, now)}）
                </span>
              )}
            </div>
            <LimitBar w={w} now={now} big />
          </div>
        ))}
        <p>使用量が時間の経過の線より右にあるときは、リセットまでに上限に達するペース。</p>
      </section>
    </div>
  );
}

export function StatusBar({
  lock,
  sync,
  rateLimits,
  onOpenLimits,
  onSaveNow,
  agent,
  onLogin,
  update,
  showLatest,
  onInstallUpdate,
}: StatusBarProps) {
  const now = useMinuteTick();
  const [open, setOpen] = useState(false);
  return (
    <footer className="status">
      <SyncItem lock={lock} sync={sync} onSaveNow={onSaveNow} />
      {lock?.state === 'mine' && (
        <>
          <span className="vsep" aria-hidden="true" />
          <span className="it" title="この端末が編集の権利（ロック）を持っています">
            <Laptop className="s" />
            {lock.lock.deviceName} で編集中
          </span>
        </>
      )}
      <span className="spacer" />
      <UpdateItem update={update} showLatest={showLatest} onInstall={onInstallUpdate} />
      <AgentItem agent={agent} onLogin={onLogin} />
      {rateLimits.length === 0 ? (
        <span className="it muted">利用上限：取得前</span>
      ) : (
        <button
          type="button"
          className="it"
          onClick={() => {
            if (!open) onOpenLimits?.();
            setOpen((o) => !o);
          }}
          aria-expanded={open}
          title="利用上限の詳細"
        >
          {rateLimits.map((w) => (
            <span key={w.name} className="it" style={{ padding: 0 }}>
              {windowLabel(w.name)}
              <LimitBar w={w} now={now} />
              <span className={`num tone ${usageTone(w.utilization)}`}>{percent(w.utilization)}</span>
            </span>
          ))}
        </button>
      )}
      {open && rateLimits.length > 0 && <LimitsPopover windows={rateLimits} now={now} />}
    </footer>
  );
}
