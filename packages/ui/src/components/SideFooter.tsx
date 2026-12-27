import {
  AlertCircle,
  ArrowUpCircle,
  Check,
  Cloud,
  CloudAlert,
  CloudCheck,
  CloudOff,
  CloudSync,
  CloudUpload,
  Gauge,
  Laptop,
  Lock,
  RefreshCw,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { AgentAuthStatus, AgyUsageGroup, CliVersionInfo, HostProjectEvent, LockView, RateLimitWindow, UpdateState } from '../client.ts';
import { AgentIcon } from './AgentIcon.tsx';
import { clockTime, percent, remainingText, resetText, usageTone, windowElapsed, windowLabel } from '../format.ts';

type SyncEvent = Extract<HostProjectEvent['event'], { type: 'sync' }>;

export interface SideFooterProps {
  /** 同期しない場所（タスク）を開いている */
  local?: boolean;
  lock?: LockView;
  sync?: SyncEvent;
  /** まだ GitHub に送っていない変更がある */
  unsynced?: boolean;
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
      <span className="plan">{status.plan ?? 'ログイン中'}</span>
      {five ? (
        <>
          {/* グラフを右端に置く（桁数が変わっても、グラフの位置と間隔が変わらない） */}
          <span className={`num tone ${usageTone(five.utilization)}`}>{percent(five.utilization)}</span>
          <UsageRing ratio={five.utilization} />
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

/** 保存状況。保存済みなら時刻だけ、まだ送っていなければ黄色で知らせる（押すとすぐ保存） */
export function syncLook(
  lock: LockView | undefined,
  sync: SyncEvent | undefined,
  unsynced: boolean,
): { icon: 'saved' | 'waiting' | 'working' | 'failed' | 'offline' | 'other' | 'idle'; text: string; title: string } {
  if (lock?.state === 'other') {
    return { icon: 'other', text: '閲覧のみ', title: `${lock.lock.deviceName} で編集中のため、この端末では閲覧のみです` };
  }
  if (lock?.state === 'offline') return { icon: 'offline', text: 'オフライン（未同期）', title: lock.message };
  if (lock?.state === 'checking') return { icon: 'working', text: '同期中', title: 'GitHub と同期して、編集の権利を確かめています' };
  if (sync?.state === 'saving') return { icon: 'working', text: '同期中', title: 'GitHub に送信しています' };
  if (sync?.state === 'error') return { icon: 'failed', text: '未同期', title: `保存に失敗しました：${sync.message ?? '原因不明'}` };
  if (unsynced) return { icon: 'waiting', text: '同期待ち', title: 'まだ GitHub に送っていない変更があります。数分ごとに自動で送ります' };
  // 開いてからまだ変更がなければ、開いたときの同期の時刻を出す
  const at = sync?.at ?? (lock?.state === 'mine' ? lock.lock.acquiredAt : undefined);
  if (!at) return { icon: 'idle', text: '', title: '保存状況' };
  return { icon: 'saved', text: clockTime(new Date(at)), title: '保存済み' };
}

const SYNC_ICONS = {
  saved: { Icon: CloudCheck, tone: 'saved' },
  waiting: { Icon: CloudUpload, tone: 'warn' },
  working: { Icon: CloudSync, tone: '' },
  failed: { Icon: CloudAlert, tone: 'err' },
  offline: { Icon: CloudOff, tone: 'warn' },
  other: { Icon: Lock, tone: 'warn' },
  idle: { Icon: Cloud, tone: '' },
} as const;

function LocalItem() {
  return (
    <span className="it sync" title="タスクはこの端末だけに保存され、ほかの端末とは同期しません">
      <Laptop className="s" />
      <span>この端末のみ</span>
    </span>
  );
}

function SyncItem({ lock, sync, unsynced, onSaveNow }: Pick<SideFooterProps, 'lock' | 'sync' | 'unsynced' | 'onSaveNow'>) {
  const { icon, text, title } = syncLook(lock, sync, unsynced ?? false);
  const { Icon, tone } = SYNC_ICONS[icon];
  // いま編集の権利を持っている端末（この端末か、ほかの端末）
  const device = lock?.state === 'mine' || lock?.state === 'other' ? lock.lock.deviceName : undefined;
  const body = (
    <>
      <Icon className="s" />
      <span className="num">{text}</span>
      {device && (
        <span className="device" title={`${device} で編集中`}>
          <Laptop className="s" />
          <span>{device}</span>
        </span>
      )}
    </>
  );
  if (!onSaveNow) {
    return (
      <span className={`it sync ${tone}`} title={title}>
        {body}
      </span>
    );
  }
  return (
    <button type="button" className={`it sync ${tone}`} onClick={onSaveNow} title={`${title}（押すとすぐ保存）`} aria-label={`${title} ${text}${device ? `。${device} で編集中` : ''}`}>
      {body}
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
    <div className="pop from-side" role="dialog" aria-label={`${title}の利用上限`}>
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

/** 左パネルの一番下：更新の知らせ・AI ごとの利用上限・保存状況 */
export function SideFooter({
  local,
  lock,
  sync,
  unsynced,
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
}: SideFooterProps) {
  const now = useMinuteTick();
  const [open, setOpen] = useState<'claude' | 'agy'>();
  // 利用上限の詳細は、この欄の外を押すか Esc で閉じる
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
    <footer className="side-foot" ref={footerRef}>
      <CliUpdateItem cli={cli} updating={cliUpdating} onUpdate={onUpdateCli} />
      <UpdateItem update={update} showLatest={showLatest} onInstall={onInstallUpdate} />
      {/* サービスごとに、ロゴ・プラン・5時間の枠の輪グラフを1行ずつ並べる（押すと5時間と週の枠の詳細） */}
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
      )}
      {local ? <LocalItem /> : <SyncItem lock={lock} sync={sync} unsynced={unsynced} onSaveNow={onSaveNow} />}
      {open === 'claude' && rateLimits.length > 0 && <LimitsPopover title="Claude Code " groups={[{ windows: rateLimits }]} now={now} />}
      {open === 'agy' && agyUsage && agyUsage.length > 0 && (
        <LimitsPopover title="Antigravity " groups={agyUsage.map((g) => ({ name: agyGroupLabel(g.name), windows: g.windows }))} now={now} />
      )}
    </footer>
  );
}
