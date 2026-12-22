import { AlertCircle, ArrowUpCircle, Check, Cloud, CloudOff, Gauge, Laptop, Lock, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { AgentAuthStatus, AgyUsageGroup, CliVersionInfo, HostProjectEvent, LockView, RateLimitWindow, UpdateState } from '../client.ts';
import { AgentIcon } from './AgentIcon.tsx';
import { clockTime, percent, remainingText, resetText, usageTone, windowElapsed, windowLabel } from '../format.ts';

type SyncEvent = Extract<HostProjectEvent['event'], { type: 'sync' }>;

export interface StatusBarProps {
  lock?: LockView;
  sync?: SyncEvent;
  rateLimits: RateLimitWindow[];
  /** 利用上限の詳細を開いた（そのときに取り直す） */
  onOpenLimits?: () => void;
  /** Antigravity のログインの状態と利用上限（入っていなければ undefined） */
  agy?: AgentAuthStatus;
  agyUsage?: AgyUsageGroup[];
  /** Antigravity の利用上限の詳細を開いた（そのときに取り直す） */
  onOpenAgyLimits?: () => void;
  /** Antigravity のログインを始める */
  onAgyLogin?: () => void;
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
  /** Claude Code CLI の版と、更新（押したときだけ行う） */
  cli?: CliVersionInfo;
  cliUpdating?: boolean;
  onUpdateCli?: () => void;
}

/** Claude Code CLI に新しい版があるときだけ出す */
function CliUpdateItem({ cli, updating, onUpdate }: { cli?: CliVersionInfo; updating?: boolean; onUpdate?: () => void }) {
  if (updating) {
    return (
      <span className="it muted">
        <RefreshCw className="s spin-icon" />
        Claude Code を更新中
      </span>
    );
  }
  if (!cli?.available) return null;
  return (
    <button
      type="button"
      className="it update"
      onClick={onUpdate}
      title={`いまは v${cli.current}。更新すると、新しいモデルも使えるようになります。動いているセッションは閉じ、次の送信で要約から続けます`}
    >
      <ArrowUpCircle className="s" />
      Claude Code を更新（v{cli.latest}）
    </button>
  );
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

/** agy の枠のまとまりの名前を短くする */
const agyGroupLabel = (name: string) => (/gemini/i.test(name) ? 'Gemini' : /claude|gpt/i.test(name) ? 'Claude・GPT' : name);

/** 5時間の枠の使用率の輪グラフ（80% で黄、95% で赤） */
function UsageRing({ ratio }: { ratio: number }) {
  const r = 6;
  const c = 2 * Math.PI * r;
  return (
    <svg className={`ring ${usageTone(ratio)}`} viewBox="0 0 16 16" aria-hidden="true">
      <circle className="t" cx="8" cy="8" r={r} />
      <circle className="v" cx="8" cy="8" r={r} strokeDasharray={`${Math.min(ratio, 1) * c} ${c}`} />
    </svg>
  );
}

/** サービス1つ分：ロゴ・プラン・5時間の枠の輪グラフ（押すと詳細）。未ログインなら押してログイン */
function ServiceItem({
  kind,
  status,
  onLogin,
  five,
  open,
  onToggle,
}: {
  kind: 'claude-code' | 'antigravity';
  status?: AgentAuthStatus;
  onLogin?: () => void;
  five?: RateLimitWindow;
  open: boolean;
  onToggle: () => void;
}) {
  const name = kind === 'antigravity' ? 'Antigravity' : 'Claude Code';
  if (!status) return null;
  if (!status.installed) {
    return (
      <span className="it warn" title={`${name} の CLI をインストールしてください`}>
        <AgentIcon agent={kind} />
        未インストール
      </span>
    );
  }
  if (!status.loggedIn) {
    return (
      <button type="button" className="it warn" onClick={onLogin} title={status.error ?? `${name}：押すとログインを開始`}>
        <AgentIcon agent={kind} />
        未ログイン
      </button>
    );
  }
  return (
    <button
      type="button"
      className="it"
      onClick={onToggle}
      aria-expanded={open}
      title={`${name}${status.plan ? `（${status.plan}）` : ''}。押すと利用上限の詳細`}
    >
      <AgentIcon agent={kind} />
      {status.plan ?? 'ログイン中'}
      {five ? (
        <>
          <UsageRing ratio={five.utilization} />
          <span className={`num tone ${usageTone(five.utilization)}`}>{percent(five.utilization)}</span>
        </>
      ) : (
        <span className="muted">取得前</span>
      )}
    </button>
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

function LimitsPopover({
  title,
  groups,
  now,
}: {
  title: string;
  /** 枠のまとまり（Claude Code は1つ。Antigravity は Gemini と「Claude・GPT」） */
  groups: { name?: string; windows: RateLimitWindow[] }[];
  now: number;
}) {
  return (
    <div className="pop from-status" role="dialog" aria-label={`${title}の利用上限`}>
      <section>
        <h4>
          <Gauge className="s" />
          {title}の利用上限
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
        {groups.map((g) => (
          <div key={g.name ?? 'all'} className="lim-group">
            {g.name && <div className="lim-group-name">{g.name}</div>}
            {g.windows.map((w) => (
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
  agy,
  agyUsage,
  onOpenAgyLimits,
  onAgyLogin,
  update,
  showLatest,
  onInstallUpdate,
  cli,
  cliUpdating,
  onUpdateCli,
}: StatusBarProps) {
  const now = useMinuteTick();
  const [open, setOpen] = useState<'claude' | 'agy'>();
  // 利用上限の詳細は、ステータスバーの外を押すか Esc で閉じる
  const footerRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!footerRef.current?.contains(e.target as Node)) setOpen(undefined);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(undefined);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <footer className="status" ref={footerRef}>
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
      <CliUpdateItem cli={cli} updating={cliUpdating} onUpdate={onUpdateCli} />
      <UpdateItem update={update} showLatest={showLatest} onInstall={onInstallUpdate} />
      {/* サービスごとに、ロゴ・プラン・5時間の枠の輪グラフを並べる（押すと5時間と週の枠の詳細） */}
      <ServiceItem
        kind="claude-code"
        status={agent}
        onLogin={onLogin}
        five={rateLimits.find((w) => w.name === 'five_hour')}
        open={open === 'claude'}
        onToggle={() => {
          if (open !== 'claude') onOpenLimits?.();
          setOpen((o) => (o === 'claude' ? undefined : 'claude'));
        }}
      />
      {agy?.installed && (
        <>
          <span className="vsep" aria-hidden="true" />
          <ServiceItem
            kind="antigravity"
            status={agy}
            onLogin={onAgyLogin}
            five={agyUsage?.[0]?.windows.find((w) => w.name === 'five_hour')}
            open={open === 'agy'}
            onToggle={() => {
              if (open !== 'agy') onOpenAgyLimits?.();
              setOpen((o) => (o === 'agy' ? undefined : 'agy'));
            }}
          />
        </>
      )}
      {open === 'claude' && rateLimits.length > 0 && <LimitsPopover title="Claude Code " groups={[{ windows: rateLimits }]} now={now} />}
      {open === 'agy' && agyUsage && agyUsage.length > 0 && (
        <LimitsPopover title="Antigravity " groups={agyUsage.map((g) => ({ name: agyGroupLabel(g.name), windows: g.windows }))} now={now} />
      )}
    </footer>
  );
}
