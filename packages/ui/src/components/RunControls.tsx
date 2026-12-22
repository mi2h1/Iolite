/**
 * 入力欄の下の切り替え：権限のモード（左）と、モデル・思考の量（右）。
 * モードはすぐ効き、モデルと思考の量は次の送信から効く（エンジン側で当てる）。
 */
import {
  Check,
  ChevronDown,
  FilePen,
  ListChecks,
  type LucideIcon,
  ShieldCheck,
  ShieldOff,
  Sparkles, ChevronRight } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { Effort, PermissionMode, RunSettings } from '../client.ts';
import type { AgentKind, AgyModelInfo, ClaudeModelInfo } from '@iolite/engine';

export const MODE_INFO: Record<PermissionMode, { label: string; hint: string; icon: LucideIcon; tone?: 'warn' | 'danger' }> = {
  default: { label: '毎回確認', hint: 'ファイルの編集やコマンドの前に確認する', icon: ShieldCheck },
  acceptEdits: { label: '編集を自動承認', hint: 'ファイルの編集は確認なし。コマンドは確認する', icon: FilePen },
  plan: { label: '計画モード', hint: '調べて計画を立てるだけ。承認してから実行する', icon: ListChecks },
  auto: { label: 'オート', hint: '安全と判断できる操作は確認なし。危ない操作だけ確認する', icon: Sparkles, tone: 'warn' },
  bypassPermissions: {
    label: 'すべて許可',
    hint: 'どの操作も確認しない。ファイルの削除やコマンドもそのまま実行する',
    icon: ShieldOff,
    tone: 'danger',
  },
};

/** Shift+Tab で順に切り替えるモード（「すべて許可」は入れない） */
export const MODE_CYCLE: readonly PermissionMode[] = ['default', 'acceptEdits', 'plan', 'auto'];
const MODE_ORDER: readonly PermissionMode[] = ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'];

export const MODELS: readonly { value: string; label: string; hint: string }[] = [
  { value: 'opus', label: 'Opus', hint: '複雑な作業と普段の作業' },
  { value: 'fable', label: 'Fable', hint: 'いちばん難しい課題' },
  { value: 'sonnet', label: 'Sonnet', hint: '軽めの作業を効率よく' },
  { value: 'haiku', label: 'Haiku', hint: 'すばやい返事' },
];

export const EFFORTS: readonly { value: Effort; label: string }[] = [
  { value: 'low', label: '低' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高' },
  { value: 'xhigh', label: 'より高' },
  { value: 'max', label: '最大' },
];

/** モデルの表示名。CLI から取った一覧（Opus 5.5 などのバージョン付き）があればそれを使う */
export const modelLabel = (model?: string, catalog?: readonly ClaudeModelInfo[]) => {
  const value = model ?? 'opus';
  return (
    catalog?.find((m) => m.value === value)?.displayName ??
    catalog?.find((m) => m.resolvedModel === value)?.displayName ??
    MODELS.find((m) => m.value === value)?.label ??
    versionedName(value)
  );
};

/** 一覧にない正式な名前を読みやすくする（claude-opus-5-5 → Opus 5.5） */
function versionedName(value: string): string {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(value);
  return m ? `${m[1]![0]!.toUpperCase()}${m[1]!.slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}` : value;
}

interface ModelChoice {
  value: string;
  label: string;
  hint: string;
}

/**
 * Claude Code のモデルの選択肢。
 * - main：呼び名（opus など）。いつも最新の版を指す。CLI に新しい呼び名が増えたら、それも出す
 * - others：版を固定するもの。いまの最新の版と、CLI の一覧にある過去の版
 */
export function claudeChoices(catalog: readonly ClaudeModelInfo[] = [], selected?: string): { main: ModelChoice[]; others: ModelChoice[] } {
  const pinned = (value: string) => value.startsWith('claude-');
  const main: ModelChoice[] = MODELS.map((m) => ({ value: m.value, label: modelLabel(m.value, catalog), hint: m.hint }));
  for (const m of catalog) {
    if (!pinned(m.value) && !main.some((c) => c.value === m.value)) main.push({ value: m.value, label: m.displayName, hint: '' });
  }
  const others: ModelChoice[] = [];
  const add = (value: string | undefined, hint: string) => {
    if (value && pinned(value) && !others.some((c) => c.value === value)) others.push({ value, label: modelLabel(value, catalog), hint });
  };
  for (const c of main) add(catalog.find((m) => m.value === c.value)?.resolvedModel, 'この版に固定');
  for (const m of catalog) add(m.value, '');
  // 一覧から消えた版を使っているスレッドでも、いま何を選んでいるかは見せる
  add(selected, '');
  return { main, others };
}
export const effortLabel = (effort?: Effort) => EFFORTS.find((e) => e.value === (effort ?? 'medium'))?.label ?? '中';

/** 外側を押したら閉じる吹き出し */
function usePopup() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return { open, setOpen, ref };
}

export interface ModeButtonProps {
  mode: PermissionMode;
  disabled?: boolean;
  onChange(mode: PermissionMode): void;
}

/** 権限のモード（入力欄の左下） */
export function ModeButton({ mode, disabled, onChange }: ModeButtonProps) {
  const { open, setOpen, ref } = usePopup();
  const info = MODE_INFO[mode];
  const Icon = info.icon;
  return (
    <span className="run-ctl" ref={ref}>
      <button
        type="button"
        className={`pill mode${info.tone ? ` ${info.tone}` : ''}`}
        onClick={() => setOpen((o) => !o)}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`権限のモード：${info.label}`}
        title={`${info.hint}（Shift+Tab で切り替え）`}
      >
        <Icon className="s" />
        {info.label}
        <ChevronDown className="s chev" />
      </button>
      {open && (
        <div className="run-menu left" role="menu" aria-label="権限のモード">
          {MODE_ORDER.map((m) => {
            const mi = MODE_INFO[m];
            const MIcon = mi.icon;
            return (
              <button
                key={m}
                type="button"
                role="menuitemradio"
                aria-checked={m === mode}
                className={mi.tone ?? ''}
                onClick={() => {
                  setOpen(false);
                  if (m !== mode) onChange(m);
                }}
              >
                <MIcon className="s" />
                <span className="run-item">
                  <b>{mi.label}</b>
                  <small>{mi.hint}</small>
                </span>
                {m === mode && <Check className="s" />}
              </button>
            );
          })}
        </div>
      )}
    </span>
  );
}

export interface ModelButtonProps {
  run: RunSettings;
  /** 担当エージェント */
  agent: AgentKind;
  /** 担当エージェントの名前とアイコン */
  agentLabel: string;
  agentIcon: ReactNode;
  disabled?: boolean;
  onChange(patch: Partial<RunSettings>): void;
  /** CLI から取った Claude Code のモデルの一覧（表示名にバージョンが付く） */
  models?: readonly ClaudeModelInfo[];
  /** Antigravity のモデルの一覧 */
  agyModels?: readonly AgyModelInfo[];
  /** 切り替えられるエージェント（ログイン済みのもの）。省くと切り替えを出さない */
  agents?: readonly { kind: AgentKind; label: string; icon: ReactNode }[];
  /** エージェントを切り替える */
  onAgentChange?(agent: AgentKind): void;
  /** すでに会話がある（切り替えると、引き継いだ新しいスレッドになる） */
  hasConversation?: boolean;
}

/** Antigravity の思考の量（agy は「最大」がない） */
const AGY_EFFORTS: readonly { value: Effort; label: string }[] = EFFORTS.filter((e) => e.value !== 'max');

/** 担当エージェントとモデル・思考の量（入力欄の右下） */
export function ModelButton({
  run,
  agent,
  agentLabel,
  agentIcon,
  disabled,
  onChange,
  models,
  agyModels,
  agents,
  onAgentChange,
  hasConversation,
}: ModelButtonProps) {
  const { open, setOpen, ref } = usePopup();
  const agy = agent === 'antigravity';
  const label = agy
    ? (agyModels?.find((m) => m.value === run.model)?.displayName ?? run.model ?? 'Gemini')
    : modelLabel(run.model, models);
  const effort = `・${effortLabel(run.effort === 'max' && agy ? 'xhigh' : run.effort)}`;
  // 「その他のモデル」の下にたたむもの：Claude Code は版を固定するもの、Antigravity は Gemini 以外（いま選んでいれば開いておく）
  const claude = claudeChoices(models, run.model);
  const agyAll = (agyModels ?? []).map((m) => ({ value: m.value, label: m.displayName, hint: '' }));
  const choices = agy ? agyAll.filter((m) => m.value.startsWith('gemini')) : claude.main;
  const others = agy ? agyAll.filter((m) => !m.value.startsWith('gemini')) : claude.others;
  const [moreOpen, setMoreOpen] = useState(false);
  const showOthers = moreOpen || others.some((m) => m.value === run.model);
  const renderChoice = (m: { value: string; label: string; hint: string }) => (
    <button
      key={m.value}
      type="button"
      role="menuitemradio"
      aria-checked={m.value === run.model}
      onClick={() => {
        if (m.value !== run.model) onChange({ model: m.value });
      }}
    >
      <span className="run-item">
        <b>{m.label}</b>
        {m.hint && <small>{m.hint}</small>}
      </span>
      {m.value === run.model && <Check className="s" />}
    </button>
  );
  return (
    <span className="run-ctl" ref={ref}>
      <button
        type="button"
        className="pill"
        onClick={() => setOpen((o) => !o)}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${agentLabel}：モデル ${label}、思考の量 ${effortLabel(run.effort)}`}
        title="エージェント・モデル・思考の量（次の送信から）"
      >
        {/* サービスはロゴで分かるので、名前は出さない（マウスを乗せると出る） */}
        <span title={agentLabel} style={{ display: 'inline-flex' }}>
          {agentIcon}
        </span>
        {label}
        {effort}
        <ChevronDown className="s chev" />
      </button>
      {open && (
        <div className="run-menu right" role="dialog" aria-label="エージェント・モデル・思考の量">
          {agents && agents.length > 1 && onAgentChange && (
            <>
              <div className="run-menu-title">エージェント</div>
              {agents.map((a) => (
                <button
                  key={a.kind}
                  type="button"
                  role="menuitemradio"
                  aria-checked={a.kind === agent}
                  onClick={() => {
                    if (a.kind !== agent) {
                      setOpen(false);
                      onAgentChange(a.kind);
                    }
                  }}
                >
                  <span className="run-item run-agent">
                    <b>
                      {a.icon}
                      {a.label}
                    </b>
                    {a.kind !== agent && hasConversation && <small>引き継いだ新しいスレッドで始める</small>}
                  </span>
                  {a.kind === agent && <Check className="s" />}
                </button>
              ))}
            </>
          )}
          <div className="run-menu-title">{agy ? 'モデル' : 'モデル（常に最新の版）'}</div>
          {choices.length === 0 && <p className="run-note">モデルの一覧を読み込み中</p>}
          {choices.map(renderChoice)}
          {others.length > 0 && (
            <>
              <button type="button" className="run-more" onClick={() => setMoreOpen((o) => !o)} aria-expanded={showOthers}>
                <ChevronRight className={`s run-more-chev${showOthers ? ' open' : ''}`} />
                {agy ? 'その他のモデル' : '版を指定'}（{others.length}）
              </button>
              {showOthers && others.map(renderChoice)}
            </>
          )}
          <div className="run-menu-title">思考の量</div>
          <div className="seg" role="radiogroup" aria-label="思考の量">
            {(agy ? AGY_EFFORTS : EFFORTS).map((e) => (
              <button
                key={e.label}
                type="button"
                role="radio"
                aria-checked={e.value === run.effort}
                className={e.value === run.effort ? 'on' : ''}
                onClick={() => {
                  if (e.value !== run.effort) onChange({ effort: e.value });
                }}
              >
                {e.label}
              </button>
            ))}
          </div>
          <p className="run-note">変更は次の送信から使われます</p>
        </div>
      )}
    </span>
  );
}
