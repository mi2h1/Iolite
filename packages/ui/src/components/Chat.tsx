import type { AgentKind, AgyModelInfo, ClaudeModelInfo, ContextUsage, PermissionMode, RunSettings, ToolImage } from '@iolite/engine';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Folder,
  GitBranch,
  CircleQuestionMark,
  ListChecks,
  FileText,
  Lock,
  LogIn,
  Paperclip,
  Shield,
  Square,
  Terminal,
  X,
} from 'lucide-react';
import { type CSSProperties, createContext, type KeyboardEvent, type ReactNode, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { type AttachedView, type ChatItem, type ChatState, currentActivity, isToolPending, onlyQuestions, runningToolIds } from '../chat-state.ts';
import type { StagedAttachment } from '../client.ts';
import { useStickToBottom } from '../stick-to-bottom.ts';
import { ActivityLine, BackgroundLines, ThinkingBlock, TodoCard } from './Activity.tsx';
import { ChatLink } from './ChatLink.tsx';
import { MODE_CYCLE, MODE_INFO, ModeButton, ModelButton } from './RunControls.tsx';
import {
  contextTone,
  percent,
  permissionTitle,
  toolDetail,
  toolHeadline,
  toolKind,
  toolLabel,
  toolResultSummary,
} from '../format.ts';
import { type Choice, pick, plainLabel, QUESTION_TOOL, readQuestions, toAnswers, writeOther } from '../questions.ts';
import { readVisual, type Visual } from '../visual-frame.ts';
import { VisualCard } from './VisualCard.tsx';

type ToolItem = Extract<ChatItem, { kind: 'tool' }>;
type PermissionItem = Extract<ChatItem, { kind: 'permission' }>;

/** リンクは新しいウィンドウ扱いにする（Electron 側で既定のブラウザに回す） */
export const markdownComponents = {
  // リンクはクリックでブラウザペイン（外のサイトは既定のブラウザ）、右クリックで独自のメニュー
  a: (props: { href?: string; children?: ReactNode }) => <ChatLink href={props.href}>{props.children}</ChatLink>,
};

// ---------- ツールの行 ----------

/** 道具の結果の画像の小さなサムネイル。マウスを載せると大きく見せる */
function ToolThumbs({ images }: { images: readonly ToolImage[] }) {
  // 大きい画像は、まわりの枠に切られないよう、ウィンドウを基準に置く（サムネイルの上、入らなければ下）
  const [big, setBig] = useState<{ src: string; left: number; top?: number; bottom?: number }>();
  const show = (src: string, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    const left = Math.max(8, Math.min(r.left, window.innerWidth - 580));
    setBig(r.top > window.innerHeight / 2 ? { src, left, bottom: window.innerHeight - r.top + 6 } : { src, left, top: r.bottom + 6 });
  };
  return (
    <div className="tool-thumbs">
      {images.map((img, i) => {
        const src = `data:${img.mediaType};base64,${img.data}`;
        return (
          <span
            key={i}
            className="tool-thumb"
            tabIndex={0}
            aria-label="スクリーンショット（マウスを載せると拡大）"
            onMouseEnter={(e) => show(src, e.currentTarget)}
            onFocus={(e) => show(src, e.currentTarget)}
            onMouseLeave={() => setBig(undefined)}
            onBlur={() => setBig(undefined)}
          >
            <img src={src} alt="" />
          </span>
        );
      })}
      {big && (
        <span className="tool-thumb-big" style={{ left: big.left, top: big.top, bottom: big.bottom }} aria-hidden="true">
          <img src={big.src} alt="" />
        </span>
      )}
    </div>
  );
}

/** 順番待ちの三点リーダー（点が順に明るくなる） */
function WaitDots() {
  return (
    <span className="wait-dots" role="img" aria-label="待機中">
      <i />
      <i />
      <i />
    </span>
  );
}

/** スレッドの作業フォルダ（分からなければ undefined） */
export const CwdContext = createContext<string | undefined>(undefined);

function ToolRow({ item, running }: { item: ToolItem; running: boolean }) {
  const cwd = useContext(CwdContext);
  const [open, setOpen] = useState(item.isError === true);
  const state = isToolPending(item) ? (running ? 'run' : 'wait') : item.isError ? 'err' : 'ok';
  return (
    <>
      <button type="button" className={`tool ${state}`} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {state === 'run' ? <span className="spin" /> : state === 'wait' ? <WaitDots /> : state === 'err' ? <X /> : <Check />}
        <span className="kind">{toolLabel(item.name)}</span>
        <span className="what">{toolHeadline(item.name, item.input, cwd)}</span>
        <span className="res">{toolResultSummary(item.name, item.result, item.isError)}</span>
        {open ? <ChevronDown className="s chev" /> : <ChevronRight className="s chev" />}
      </button>
      {open && (
        <div className="tool-detail">
          <div className="lbl">入力</div>
          <pre>{toolDetail(item.input)}</pre>
          <div className="lbl">結果</div>
          <pre>{item.result ?? (state === 'run' ? '実行中' : state === 'wait' ? '待機中' : '記録なし')}</pre>
        </div>
      )}
      {item.images && item.images.length > 0 && <ToolThumbs images={item.images} />}
    </>
  );
}

/** 続けて実行されたツールを1つの枠にまとめる。返答中は開き、終わったら畳む（失敗があれば開いたまま） */
export function ToolGroup({ items, active }: { items: ToolItem[]; active: boolean }) {
  const failed = items.filter((i) => i.isError).length;
  const running = runningToolIds(items);
  const [manual, setManual] = useState<boolean>();
  const open = manual ?? (active || failed > 0);
  const counts = new Map<string, number>();
  for (const i of items) counts.set(toolLabel(i.name), (counts.get(toolLabel(i.name)) ?? 0) + 1);
  const breakdown = [...counts].map(([k, n]) => `${k} ${n}`).join('・');
  const thumbs = items.flatMap((i) => i.images ?? []).slice(-4);

  return (
    <div className={`tools${open ? ' open' : ''}`}>
      <button type="button" className="tools-head" onClick={() => setManual(!open)} aria-expanded={open}>
        {open ? <ChevronDown className="s" /> : <ChevronRight className="s" />}
        <span>{items.length} 件の操作</span>
        {!open && <span>{breakdown}</span>}
        <span className="spacer" />
        {/* 返答が続いていても、このまとまりの操作が全部終わっていればチェックにする */}
        {failed > 0 && <span className="err">{failed} 件失敗</span>}
        {running.size > 0 ? <span className="spin" /> : failed === 0 && <Check className="s ok" aria-label="完了" />}
      </button>
      {open && items.map((item) => <ToolRow key={item.id} item={item} running={running.has(item.id)} />)}
      {/* 畳んでいても、スクリーンショットはサムネイルで見せる */}
      {!open && thumbs.length > 0 && <ToolThumbs images={thumbs} />}
    </div>
  );
}

// ---------- 許可の確認 ----------

/** 読んでから選ぶもの（Enter・Esc では答えない） */
const READ_FIRST: ReadonlySet<string> = new Set(['ExitPlanMode', QUESTION_TOOL]);

/** 計画の承認で選べるモード（計画のあとに、どう実行するか） */
const PLAN_NEXT_MODES: readonly PermissionMode[] = ['acceptEdits', 'default', 'auto'];

/** 計画モードで立てた計画（ExitPlanMode）を見せて、承認するか修正を頼むかを選ぶ */
function PlanCard({
  item,
  onAnswer,
}: {
  item: PermissionItem;
  onAnswer(behavior: 'allow' | 'deny', extra: { mode?: PermissionMode; message?: string }): void;
}) {
  const [mode, setMode] = useState<PermissionMode>('acceptEdits');
  const [revising, setRevising] = useState(false);
  const [feedback, setFeedback] = useState('');
  const input = item.input as { plan?: unknown } | undefined;
  const plan = typeof input?.plan === 'string' ? input.plan : '';

  if (item.resolved) {
    return (
      <div className={`perm-done ${item.resolved}`}>
        {item.resolved === 'allow' ? <Check /> : <X />}
        <span>{item.resolved === 'allow' ? '計画を承認' : '修正を依頼'}</span>
      </div>
    );
  }

  return (
    <div className="perm plan" role="group" aria-label="計画の確認" data-permission={item.id}>
      <div className="perm-head">
        <ListChecks />
        計画の確認
      </div>
      <div className="perm-body">
        <div className="plan-text asst">
          <Markdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
            {plan || '（計画の中身がありません）'}
          </Markdown>
        </div>
        {revising ? (
          <div className="plan-revise">
            <textarea
              value={feedback}
              onChange={(e) => setFeedback(e.target.value)}
              placeholder="直してほしい点"
              rows={3}
              aria-label="直してほしい点"
              autoFocus
            />
            <div className="perm-foot">
              <button
                type="button"
                className="btn primary"
                disabled={!feedback.trim()}
                onClick={() => onAnswer('deny', { message: feedback.trim() })}
              >
                修正を依頼
              </button>
              <button type="button" className="btn" onClick={() => setRevising(false)}>
                キャンセル
              </button>
            </div>
          </div>
        ) : (
          <div className="perm-foot">
            <button type="button" className="btn primary" onClick={() => onAnswer('allow', { mode })}>
              計画を承認
            </button>
            <label className="plan-mode">
              実行のモード
              <select value={mode} onChange={(e) => setMode(e.target.value as PermissionMode)}>
                {PLAN_NEXT_MODES.map((m) => (
                  <option key={m} value={m}>
                    {MODE_INFO[m].label}
                  </option>
                ))}
              </select>
            </label>
            <span className="spacer" />
            <button type="button" className="btn" onClick={() => setRevising(true)}>
              修正を依頼
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/** Claude からの質問。選択肢を選ぶか、自由に書いて答える。いくつかあれば1問ずつ出し、最後にまとめて送る */
function QuestionCard({
  item,
  onAnswer,
}: {
  item: PermissionItem;
  onAnswer(behavior: 'allow' | 'deny', extra: { message?: string; answers?: Record<string, string> }): void;
}) {
  const questions = useMemo(() => readQuestions(item.input) ?? [], [item.input]);
  const [choices, setChoices] = useState<readonly (Choice | undefined)[]>([]);
  const [step, setStep] = useState(0);
  const change = (i: number, c: Choice) => setChoices((all) => questions.map((_, k) => (k === i ? c : all[k])));

  if (item.resolved) {
    return (
      <div className={`q-done ${item.resolved}`}>
        {questions.map((q) => (
          <div key={q.question}>
            <span className="q-asked">{q.question}</span>
            <span className="q-answer">
              {item.resolved === 'allow' ? <Check /> : <X />}
              {item.resolved === 'deny' ? '回答しませんでした' : (item.answers?.[q.question]?.split(', ').map(plainLabel).join('、') ?? '回答済み')}
            </span>
          </div>
        ))}
      </div>
    );
  }

  const answers = toAnswers(questions, choices);
  const current = questions[step];
  const last = step === questions.length - 1;
  return (
    <div className="perm question" role="group" aria-label="質問" data-permission={item.id}>
      <div className="perm-head">
        <CircleQuestionMark />
        質問
        {questions.length > 1 && (
          <span className="q-step">
            {step + 1}/{questions.length}
          </span>
        )}
      </div>
      <div className="perm-body">
        {[current].map((q) => {
          if (!q) return null;
          const i = step;
          const c = choices[i];
          const type = q.multiSelect ? 'checkbox' : 'radio';
          const name = `${item.id}-${i}`;
          return (
            <fieldset key={q.question} className="q">
              <legend>
                {q.header && <span className="tag">{q.header}</span>}
                {q.question}
                {q.multiSelect && <small>（複数選択可）</small>}
              </legend>
              {q.options.map((o) => {
                const on = c?.labels.includes(o.label) ?? false;
                return (
                  <label key={o.label} className={`q-opt${on ? ' on' : ''}`}>
                    <input type={type} name={name} checked={on} onChange={() => change(i, pick(q, c, o.label))} />
                    <span className="q-text">
                      <span>
                        {o.text}
                        {o.recommended && <span className="tag">推奨</span>}
                      </span>
                      {o.description && <small>{o.description}</small>}
                      {on && o.preview && <pre>{o.preview}</pre>}
                    </span>
                  </label>
                );
              })}
              <label className={`q-opt${c?.other !== undefined ? ' on' : ''}`}>
                <input
                  type={type}
                  name={name}
                  checked={c?.other !== undefined}
                  onChange={(e) => change(i, writeOther(q, c, e.target.checked ? '' : undefined))}
                />
                <span className="q-text">
                  <span>その他</span>
                  {c?.other !== undefined && (
                    <textarea
                      value={c.other}
                      onChange={(e) => change(i, writeOther(q, c, e.target.value))}
                      placeholder="回答を入力"
                      aria-label={`${q.question} の回答`}
                      rows={2}
                      autoFocus
                    />
                  )}
                </span>
              </label>
            </fieldset>
          );
        })}
        <div className="perm-foot">
          {step > 0 && (
            <button type="button" className="btn" onClick={() => setStep(step - 1)}>
              戻る
            </button>
          )}
          {last ? (
            <button type="button" className="btn primary" disabled={!answers} onClick={() => answers && onAnswer('allow', { answers })}>
              回答
            </button>
          ) : (
            <button
              type="button"
              className="btn primary"
              disabled={!current || !toAnswers([current], [choices[step]])}
              onClick={() => setStep(step + 1)}
            >
              次へ
            </button>
          )}
          <span className="spacer" />
          <button type="button" className="btn" onClick={() => onAnswer('deny', { message: DECLINED })}>
            回答しない
          </button>
        </div>
      </div>
    </div>
  );
}

/** 「回答しない」を押したときに Claude へ伝えること */
const DECLINED = '作者は質問に答えませんでした。答えを決めつけて進めず、必要なら会話の中で確認してください。';

function PermissionCard({ item, onAnswer }: { item: PermissionItem; onAnswer(behavior: 'allow' | 'deny'): void }) {
  const [detail, setDetail] = useState(false);
  const what = toolHeadline(item.toolName, item.input);

  if (item.resolved) {
    return (
      <div className={`perm-done ${item.resolved}`}>
        {item.resolved === 'allow' ? <Check /> : <X />}
        <span>{item.resolved === 'allow' ? '許可' : '拒否'}</span>
        <span className="what">{what || toolLabel(item.toolName)}</span>
      </div>
    );
  }

  return (
    <div className="perm" role="group" aria-label="許可の確認" data-permission={item.id}>
      <div className="perm-head">
        <Shield />
        {permissionTitle(item.toolName)}
      </div>
      <div className="perm-body">
        {item.description && <p>{item.description}</p>}
        {what && (
          <div className="cmd">
            {toolKind(item.toolName) === 'command' ? <Terminal className="s" /> : null}
            <span>{what}</span>
          </div>
        )}
        {detail && <pre className="perm-detail">{toolDetail(item.input)}</pre>}
        <div className="perm-foot">
          <button type="button" className="btn primary" onClick={() => onAnswer('allow')}>
            許可 <span className="kbd">Enter</span>
          </button>
          <button type="button" className="btn" onClick={() => onAnswer('deny')}>
            拒否 <span className="kbd">Esc</span>
          </button>
          <span className="spacer" />
          <button type="button" className="btn ghost" onClick={() => setDetail((d) => !d)} aria-expanded={detail}>
            詳細 {detail ? <ChevronDown className="s" /> : <ChevronRight className="s" />}
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------- 添付 ----------

/** 発言に添えた添付（プレビューがなければ名前だけ） */
function AttachedList({ items }: { items: AttachedView[] }) {
  return (
    <div className="attached">
      {items.map((a, i) =>
        a.preview ? (
          <img key={i} src={a.preview} alt={a.name} title={a.name} />
        ) : (
          <span key={i} className="attach-chip" title={a.name}>
            <FileText className="s" />
            <span className="attach-name">{a.name}</span>
          </span>
        ),
      )}
    </div>
  );
}

// ---------- お知らせ ----------

function Notice({ item, onLogin }: { item: Extract<ChatItem, { kind: 'notice' }>; onLogin?: () => void }) {
  if (item.tone === 'info') {
    return (
      <div className="divider" role="note">
        <span>{item.text}</span>
      </div>
    );
  }
  return (
    <div className={`note ${item.tone === 'error' ? 'err' : 'warn'}`} role={item.tone === 'error' ? 'alert' : 'note'}>
      {item.tone === 'error' ? <AlertCircle /> : <AlertTriangle />}
      <div>
        {item.text}
        {item.hint && <small>{item.hint}</small>}
      </div>
      {item.action === 'login' && onLogin && (
        <button type="button" className="btn" style={{ marginLeft: 'auto' }} onClick={onLogin}>
          <LogIn className="s" />
          ログイン
        </button>
      )}
    </div>
  );
}

// ---------- コンテキスト ----------

/** しきい値までを1周とする輪 */
/** コンテキストの短い横棒（切り替えの線までの進み具合。80% で黄、95% で赤） */
/** 使ったトークンがこれを超えると切り替える（エンジンの swapTokens と同じ） */
const SWAP_TOKENS = 200_000;

export function ContextBar({ ratio, threshold }: { ratio: number; threshold: number }) {
  const fraction = Math.min(threshold > 0 ? ratio / threshold : 0, 1);
  return (
    <span className={`ctx-bar ${contextTone(ratio, threshold)}`} aria-hidden="true">
      <i style={{ width: `${fraction * 100}%` }} />
    </span>
  );
}

export function ContextRing({ ratio, threshold }: { ratio: number; threshold: number }) {
  const fraction = Math.min(ratio / threshold, 1);
  const r = 6;
  const c = 2 * Math.PI * r;
  return (
    <svg className={`ring ${contextTone(ratio, threshold)}`} viewBox="0 0 16 16" aria-hidden="true">
      <circle className="t" cx="8" cy="8" r={r} />
      <circle className="v" cx="8" cy="8" r={r} strokeDasharray={`${fraction * c} ${c}`} />
    </svg>
  );
}

function ContextPopover({ usage, threshold }: { usage: ContextUsage; threshold: number }) {
  return (
    <div className="pop from-composer" role="dialog" aria-label="コンテキストの使用量">
      <section>
        <h4>コンテキスト</h4>
        <div className="meter-top">
          <strong className={`num tone ${contextTone(usage.ratio, threshold)}`}>{percent(usage.ratio)}</strong>
          <span className="sub num">
            {usage.used.toLocaleString()} / {usage.size.toLocaleString()}
          </span>
          <span className="r">切り替え {percent(threshold)}</span>
        </div>
        <div className={`bar big ${contextTone(usage.ratio, threshold)}`}>
          <span className="zone" style={{ width: `${(1 - threshold) * 100}%` }} />
          <i style={{ width: `${Math.min(usage.ratio, 1) * 100}%` }} />
          <b style={{ left: `${threshold * 100}%` }} />
        </div>
        <div className="scale">
          <span style={{ left: '0%', transform: 'none' }}>0%</span>
          <span style={{ left: `${threshold * 100}%` }}>{percent(threshold)}</span>
          <span style={{ left: '100%', transform: 'translateX(-100%)' }}>100%</span>
        </div>
        <p>{percent(threshold)} を超えると、要約を引き継いで新しいセッションに切り替え。斜線の範囲は使用しない。</p>
      </section>
    </div>
  );
}

// ---------- 見出し ----------

export interface ChatHeaderProps {
  title: string;
  /** 見出しの右に置くボタン（差分・ブラウザ・ターミナル） */
  tools?: ReactNode;
}

// ---------- 本体 ----------

export interface ChatProps {
  /** サブエージェントの中身を右のパネルで見る */
  onOpenSubagent?(id: string): void;
  /** 読んでいた位置を覚える単位 */
  threadId: string;
  header: ChatHeaderProps;
  chat: ChatState;
  /** 入力中の文（スレッドごとに App が持つ。ターミナルの選択を貼れるように） */
  draft: string;
  onDraftChange(text: string): void;
  /** 送る前の添付 */
  attachments: StagedAttachment[];
  /** 添付を足す（files を省くとファイルを選ぶ画面）。使えない環境では undefined */
  onAttach?(files?: File[]): void;
  onRemoveAttachment(id: string): void;
  /** 送信できない理由（ほかの端末で編集中など）。送信できれば undefined */
  readOnly?: string;
  agentLabel: string;
  /** 担当エージェント */
  agent: AgentKind;
  /** CLI から取ったモデルの一覧（表示名にバージョンが付く） */
  models?: readonly ClaudeModelInfo[];
  /** Antigravity のモデルの一覧 */
  agyModels?: readonly AgyModelInfo[];
  /** 切り替えられるエージェント（ログイン済みのもの） */
  agents?: readonly { kind: AgentKind; label: string; icon: ReactNode }[];
  /** エージェントを切り替える（会話があれば、引き継いだ新しいスレッドになる） */
  onAgentChange?(agent: AgentKind): void;
  /**
   * 作業ブランチ（入力欄の下、権限のモードの右隣）。onClick があれば押して変えられる。
   * warn はフォルダのブランチと食い違っているとき
   */
  branchControl?: { label: string; title: string; warn?: boolean; onClick?: () => void };
  /** 入力欄の下の作業フォルダ（押すと変える） */
  folderControl?: { label: string; title: string; onClick?: () => void };
  /** アーカイブしたスレッド（送ると戻る） */
  archived?: { onRestore?: () => void };
  /** マージ済みのため作業ブランチを移したお知らせ（次の送信で消える） */
  branchMoved?: { from: string; to: string };
  /** スレッドの作業ブランチと、プロジェクトのフォルダのいまのブランチが違うときの案内 */
  branchNotice?: { expected: string; current?: string; working: boolean; onSwitch?: () => void };
  /** 会話がまだないときの案内（省略時は「メッセージを入力して開始」） */
  emptyNote?: string;
  /** 担当エージェントのアイコン */
  agentIcon: ReactNode;
  /** 権限のモード・モデル・思考の量 */
  run: RunSettings;
  onRunChange(patch: Partial<RunSettings>): void;
  context?: ContextUsage;
  swapThreshold: number;
  onSend(text: string): void;
  onInterrupt(): void;
  /** 待ちの発言を取り下げる（入力欄に戻す） */
  onCancelQueued?(id: string): void;
  /** いまの作業を止めて、送信待ちの追記をすぐに読ませる */
  onSendNow?(): void;
  onPermission(
    requestId: string,
    behavior: 'allow' | 'deny',
    extra?: { mode?: PermissionMode; message?: string; answers?: Record<string, string> },
  ): void;
  /** Claude Code CLI のログインを始める（アプリ内のターミナルで） */
  onLogin?(): void;
}

type Block = { type: 'item'; item: ChatItem } | { type: 'visual'; id: string; visual: Visual } | { type: 'tools'; id: string; items: ToolItem[] };

/** やることリストの更新は、操作の行ではなくカードで見せる */
const PLAN_TOOL = 'mcp__iolite__update_plan';

/** 図・デザイン案を見せる道具 */
const VISUAL_TOOL = 'mcp__iolite__show_visual';

/** 続いたツールの項目を1つのまとまりにする */
function toBlocks(items: ChatItem[]): Block[] {
  const blocks: Block[] = [];
  for (const item of items) {
    if (item.kind === 'tool' && item.name === PLAN_TOOL) continue;
    // 図は、操作の行ではなくカードで見せる（失敗したもの・中身が読めないものは行のまま）
    const visual = item.kind === 'tool' && item.name === VISUAL_TOOL && !item.isError ? readVisual(item.input) : undefined;
    if (visual) {
      blocks.push({ type: 'visual', id: item.id, visual });
      continue;
    }
    const last = blocks.at(-1);
    if (item.kind === 'tool') {
      if (last?.type === 'tools') last.items.push(item);
      else blocks.push({ type: 'tools', id: `g-${item.id}`, items: [item] });
    } else {
      blocks.push({ type: 'item', item });
    }
  }
  return blocks;
}

export function Chat(props: ChatProps) {
  const { header, chat, draft, onDraftChange: setDraft, readOnly, onSend, onInterrupt, onPermission } = props;
  const bottomRef = useRef<HTMLDivElement>(null);
  const msgsRef = useRef<HTMLDivElement>(null);
  const [contextOpen, setContextOpen] = useState(false);
  // コンテキストの詳細は、外を押すか Esc で閉じる
  const contextRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!contextOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!contextRef.current?.contains(e.target as Node)) setContextOpen(false);
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setContextOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [contextOpen]);
  /** ファイルを入力欄の上に持ってきている */
  const [dragging, setDragging] = useState(false);
  const blocks = useMemo(() => toBlocks(chat.items), [chat.items]);
  // 最後の作者の発言より後ろ（＝今の返答）のツールの枠は、返答中は開いておく
  const lastUserBlock = blocks.findLastIndex((b) => b.type === 'item' && b.item.kind === 'user');
  const lastItem = chat.items.at(-1);
  const activity = useMemo(() => currentActivity(chat), [chat]);
  const pending = chat.items.filter((i): i is PermissionItem => i.kind === 'permission' && !i.resolved);
  const firstPending = pending[0];
  const asking = onlyQuestions(chat);
  // 引き継ぎの整理中は止められないので出さない（終わりしだい送られる）
  const sendNow = props.onSendNow && !chat.wrappingUp && (
    <button type="button" className="queued-now" onClick={props.onSendNow} title="いまの作業を止めて、すぐに送信（裏の作業は続きます）">
      <ArrowUp className="s" />
      {chat.queued.length > 1 ? 'すべて今すぐ送信' : '今すぐ送信'}
    </button>
  );

  // 入力欄は会話の上に重ねて置く（会話のスクロールバーを一番下まで伸ばすため）。
  // 入力欄の高さだけ、会話の下に余白をとる
  const chatRef = useRef<HTMLElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const [composerH, setComposerH] = useState(0);
  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setComposerH(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 一番下を見ているときだけ、新しい項目や流れてくる文字に合わせて下まで送る。
  // 上にスクロールして読んでいるあいだは動かさず、「一番下へ」のボタンを出す
  const colRef = useRef<HTMLDivElement>(null);
  const { atBottom, follow, toBottom } = useStickToBottom(msgsRef, colRef, props.threadId, chat.historyLoaded);
  // 自分で送ったときは、一番下へ戻る
  const lastUserId = chat.items.findLast((i) => i.kind === 'user')?.id;
  const seenUserId = useRef<string | undefined>(undefined);
  const loadedRef = useRef(false);
  useEffect(() => {
    // 履歴を読み終えたときは、送ったのではないので、前に読んでいた位置のままにする
    if (!loadedRef.current) {
      loadedRef.current = chat.historyLoaded;
      seenUserId.current = lastUserId;
      follow();
    } else if (seenUserId.current !== lastUserId) {
      seenUserId.current = lastUserId;
      toBottom(false);
    } else follow();
  }, [chat.items.length, lastItem, chat.thinking, chat.historyLoaded, lastUserId, composerH, follow, toBottom]);
  const scrollToBottom = () => toBottom(true);

  // 許可の確認はキーでも答えられる（入力欄に文字があるとき・ダイアログが開いているときは効かせない）
  useEffect(() => {
    // 計画の確認と質問はキーでは答えない（読んでから選ぶもの）
    if (!firstPending || READ_FIRST.has(firstPending.toolName)) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.isComposing || document.querySelector('dialog[open]')) return;
      const active = document.activeElement;
      if (active instanceof HTMLTextAreaElement && active.value.trim()) return;
      if (active instanceof HTMLInputElement) return;
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        onPermission(firstPending.id, 'allow');
      } else if (e.key === 'Escape') {
        e.preventDefault();
        onPermission(firstPending.id, 'deny');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [firstPending, onPermission]);

  // 返答の途中は Esc で止める（許可の確認が出ているときは、その「許可しない」が先）。
  // まだ取り込まれていない追記は入力欄に戻る
  useEffect(() => {
    if (!chat.busy || readOnly) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229 || document.querySelector('dialog[open]')) return;
      if (firstPending && !READ_FIRST.has(firstPending.toolName)) {
        const active = document.activeElement;
        // 入力欄が空なら、許可の確認の Esc（許可しない）に任せる
        if (!(active instanceof HTMLTextAreaElement && active.value.trim())) return;
      }
      e.preventDefault();
      onInterrupt();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [chat.busy, readOnly, firstPending, onInterrupt]);

  const hasAttachments = props.attachments.length > 0;

  // 入力欄の高さは中身に合わせる。空や1行のときは1行の形（左に添付・右に送信）、
  // 改行・折り返し・添付があれば広げた形（本文を上に、添付は左下・送信は右下）にする
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // 図の中の「この案にする」などを押したら、入力欄に入れる（送るのは作者）
  const draftRef = useRef({ draft, setDraft });
  useEffect(() => {
    draftRef.current = { draft, setDraft };
  });
  const fillPrompt = useCallback((text: string) => {
    const { draft: now, setDraft: set } = draftRef.current;
    set(now.trim() ? `${now.trimEnd()}\n${text}` : text);
    textareaRef.current?.focus();
  }, []);
  /** 折り返しで広げたときの文字数（それより短くなるまで広げたままにして、形が行き来しないようにする） */
  const wrappedAt = useRef<number | undefined>(undefined);
  const [wrapped, setWrapped] = useState(false);
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const line = parseFloat(getComputedStyle(el).lineHeight) || 22;
    const pad = parseFloat(getComputedStyle(el).paddingTop) + parseFloat(getComputedStyle(el).paddingBottom);
    const overflow = el.scrollHeight > line + pad + 2;
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
    if (!wrapped && overflow && !draft.includes('\n')) {
      wrappedAt.current = draft.length;
      setWrapped(true);
    } else if (wrapped && (wrappedAt.current === undefined || draft.length < wrappedAt.current)) {
      wrappedAt.current = undefined;
      setWrapped(false);
    }
  }, [draft, wrapped, hasAttachments]);
  const expanded = hasAttachments || draft.includes('\n') || wrapped;
  const submit = () => {
    const text = draft.trim();
    if ((!text && !hasAttachments) || readOnly) return;
    // 返答の途中は追記として待ちに入れる（添付は終わってから）
    if (chat.busy && (hasAttachments || !text)) return;
    onSend(text);
    setDraft('');
    historyRef.current = -1;
  };

  // ↑↓ で、これまでに送った発言を呼び出す（入力欄が空か、呼び出したままのときだけ）
  const historyRef = useRef(-1);
  const sentTexts = useMemo(
    () => chat.items.flatMap((i) => (i.kind === 'user' && i.text.trim() ? [i.text] : [])).reverse(),
    [chat.items],
  );
  const recall = (dir: 1 | -1): boolean => {
    const current = historyRef.current;
    if (draft.trim() && draft !== sentTexts[current]) return false;
    const next = current + dir;
    if (next < -1 || next >= sentTexts.length) return false;
    historyRef.current = next;
    setDraft(next === -1 ? '' : sentTexts[next]!);
    return true;
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      const el = e.currentTarget;
      // 1行目で↑、最後の行で↓のときだけ呼び出す（文の中の移動はふつうに動かす）
      const atTop = !el.value.slice(0, el.selectionStart).includes('\n');
      const atBottom = !el.value.slice(el.selectionEnd).includes('\n');
      if ((e.key === 'ArrowUp' ? atTop : atBottom) && recall(e.key === 'ArrowUp' ? 1 : -1)) e.preventDefault();
      return;
    }
    // Shift+Tab で権限のモードを順に切り替える（「すべて許可」は飛ばす）
    if (e.key === 'Tab' && e.shiftKey) {
      e.preventDefault();
      if (readOnly) return;
      const index = MODE_CYCLE.indexOf(props.run.permissionMode);
      props.onRunChange({ permissionMode: MODE_CYCLE[(index + 1) % MODE_CYCLE.length]! });
      return;
    }
    // 日本語の変換中の Enter では送らない
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      // 許可待ちで入力欄が空なら、Enter は許可の答えに回す（上のキー操作）
      if (!draft.trim() && firstPending) return;
      submit();
    }
  };

  const scrollToPending = () => {
    if (!firstPending) return;
    msgsRef.current
      ?.querySelector(`[data-permission="${firstPending.id}"]`)
      ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  };

  const usage = props.context;
  // 割合と、使ったトークンの上限の、早いほうで切り替わる
  const swapAt = usage?.size ? Math.min(props.swapThreshold, SWAP_TOKENS / usage.size) : props.swapThreshold;
  const remaining = usage ? swapAt - usage.ratio : undefined;

  return (
    <section className="chat" aria-label="チャット" ref={chatRef} style={{ '--composer-h': `${composerH}px` } as CSSProperties}>
      <header className="chat-head">
        <h1 title={header.title}>{header.title}</h1>
        {pending.length > 0 && (
          <button type="button" className="tag wait" onClick={scrollToPending}>
            {asking ? '回答待ち' : '許可待ち'} {pending.length} 件
          </button>
        )}
        <span className="spacer" />
        {header.tools}
      </header>

      <div className="msgs-wrap">
        <div className="msgs" ref={msgsRef}>
          <div className="col" ref={colRef}>
            {chat.items.length === 0 && !chat.busy && <div className="empty-chat">{props.emptyNote ?? 'メッセージを入力して開始'}</div>}
            {blocks.map((b, index) => {
              if (b.type === 'tools') {
                const active = chat.busy && index > lastUserBlock;
                return <ToolGroup key={b.id} items={b.items} active={active} />;
              }
              if (b.type === 'visual') return <VisualCard key={b.id} visual={b.visual} onPrompt={readOnly ? undefined : fillPrompt} />;
              const item = b.item;
              switch (item.kind) {
                case 'user':
                  return (
                    <div data-user-message key={item.id} className={`user${item.from ? ' from-thread' : ''}`}>
                      {item.from && <div className="user-from">スレッド{item.from}からの質問</div>}
                      {item.attachments && <AttachedList items={item.attachments} />}
                      {item.text}
                      {item.text && <CopyButton text={item.text} />}
                    </div>
                  );
                case 'thinking':
                  return <ThinkingBlock key={item.id} item={item} />;
                case 'plan':
                  return <TodoCard key={item.id} plan={item.plan} />;
                case 'assistant':
                  return (
                    <div key={item.id} className={`asst${item.streaming ? ' streaming' : ''}`}>
                      <Markdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                        {item.text}
                      </Markdown>
                      {!item.streaming && <CopyButton text={item.text} />}
                    </div>
                  );
                case 'permission':
                  return item.toolName === 'ExitPlanMode' ? (
                    <PlanCard key={item.id} item={item} onAnswer={(b2, extra) => onPermission(item.id, b2, extra)} />
                  ) : item.toolName === QUESTION_TOOL && readQuestions(item.input) ? (
                    <QuestionCard key={item.id} item={item} onAnswer={(b2, extra) => onPermission(item.id, b2, extra)} />
                  ) : (
                    <PermissionCard key={item.id} item={item} onAnswer={(b2) => onPermission(item.id, b2)} />
                  );
                case 'notice':
                  return <Notice key={item.id} item={item} onLogin={props.onLogin} />;
                default:
                  return null;
              }
            })}
            {!chat.busy && chat.background && (
              <BackgroundLines tasks={chat.background} runs={chat.subagents} onOpenSubagent={props.onOpenSubagent} />
            )}
            {activity && <ActivityLine activity={activity} startedAt={chat.turnStartedAt} />}
            <div ref={bottomRef} />
          </div>
        </div>
        {!atBottom && (
          <button
            type="button"
            className={`to-bottom${chat.busy ? ' busy' : ''}`}
            onClick={scrollToBottom}
            aria-label={chat.busy ? '一番下へ（返答中）' : '一番下へ'}
            title={chat.busy ? '一番下へ（返答中）' : '一番下へ'}
          >
            <ArrowDown className="s" />
          </button>
        )}
      </div>

      <div className="composer-wrap" ref={composerRef}>
        {chat.queued.length > 0 && (
          <ul className="queued-list" aria-label="送信待ちの追記">
            {chat.queued.map((q) => (
              <li key={q.id} className="queued-item">
                <span className="queued-text">{q.text}</span>
                <span className="queued-tag">送信待ち</span>
                {chat.queued.length === 1 && sendNow}
                {props.onCancelQueued && (
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => props.onCancelQueued?.(q.id)}
                    title="取り消して入力欄に戻す"
                    aria-label="取り消して入力欄に戻す"
                  >
                    <X className="s" />
                  </button>
                )}
              </li>
            ))}
            {chat.queued.length > 1 && sendNow && <li className="queued-all">{sendNow}</li>}
          </ul>
        )}
        {props.archived && (
          <div className="note branch-note" role="note">
            <Archive />
            <div>
              アーカイブしたスレッドです
              <small>送ると、アーカイブから戻って続きが始まります</small>
            </div>
            {props.archived.onRestore && !readOnly && (
              <button type="button" className="btn" style={{ marginLeft: 'auto' }} onClick={props.archived.onRestore}>
                <ArchiveRestore className="s" />
                戻す
              </button>
            )}
          </div>
        )}
        {props.branchMoved && !props.branchNotice && (
          <div className="note branch-note" role="note">
            <GitBranch />
            <div>
              作業ブランチを {props.branchMoved.from} から {props.branchMoved.to} に変更
              <small>{props.branchMoved.from} は {props.branchMoved.to} にマージ済みのため</small>
            </div>
          </div>
        )}
        {props.branchNotice && (
          <div className="note warn branch-note" role="note">
            <GitBranch />
            <div>
              このスレッドは {props.branchNotice.expected} で作業していました
              <small>
                いまのフォルダは {props.branchNotice.current ?? '不明'}。このまま送ると、{props.branchNotice.current ?? 'いまのブランチ'}{' '}
                の上で作業します
              </small>
            </div>
            {props.branchNotice.onSwitch && (
              <button
                type="button"
                className="btn"
                style={{ marginLeft: 'auto' }}
                onClick={props.branchNotice.onSwitch}
                disabled={props.branchNotice.working}
              >
                {props.branchNotice.working ? <span className="spin" /> : <GitBranch className="s" />}
                {props.branchNotice.expected} に切り替える
              </button>
            )}
          </div>
        )}
        <div
          className={`composer${readOnly ? ' ro' : ''}${dragging ? ' drop' : ''}${expanded ? ' expanded' : ''}`}
          onDragOver={(e) => {
            if (readOnly || !props.onAttach || !e.dataTransfer.types.includes('Files')) return;
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            setDragging(false);
            if (readOnly || !props.onAttach || e.dataTransfer.files.length === 0) return;
            e.preventDefault();
            props.onAttach([...e.dataTransfer.files]);
          }}
        >
          {hasAttachments && !readOnly && (
            <div className="attach-row">
              {props.attachments.map((a) => (
                <span key={a.id} className="attach-chip" title={a.name}>
                  {a.preview ? <img src={a.preview} alt="" /> : <FileText className="s" />}
                  <span className="attach-name">{a.name}</span>
                  <button
                    type="button"
                    className="attach-x"
                    onClick={() => props.onRemoveAttachment(a.id)}
                    aria-label={`${a.name} の添付を取り消す`}
                    title="添付を取り消す"
                  >
                    <X className="s" />
                  </button>
                </span>
              ))}
            </div>
          )}
          {readOnly ? (
            <div className="ro-note">
              <Lock className="s" />
              {readOnly}
            </div>
          ) : (
            <textarea
              ref={textareaRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKeyDown}
              onPaste={(e) => {
                // 画像などのファイルが貼り付けられたら添付にする（文字はそのまま貼る）
                const files = [...e.clipboardData.files];
                if (files.length === 0 || !props.onAttach) return;
                e.preventDefault();
                props.onAttach(files);
              }}
              placeholder={
                firstPending
                  ? asking
                    ? '回答待ち（追加の指示も入力可）'
                    : '許可待ち（追加の指示も入力可）'
                  : chat.busy
                    ? '追記を入力（作業の区切りで取り込みます。Esc で停止）'
                    : 'メッセージを入力（Enter で送信、Shift+Enter で改行）'
              }
              rows={1}
              aria-label="メッセージ"
            />
          )}
          <div className="composer-foot">
            {props.onAttach && (
              <button
                type="button"
                className="pill composer-attach"
                onClick={() => props.onAttach?.()}
                disabled={!!readOnly}
                aria-label="ファイルを添付"
                title="ファイルを添付（貼り付け・ドロップでも可）"
              >
                <Paperclip className="s" />
              </button>
            )}
            <span className="spacer" />
            {chat.busy && !draft.trim() ? (
              <button type="button" className="send stop composer-send" onClick={onInterrupt} title="停止（Esc）" aria-label="停止">
                <Square className="s" />
              </button>
            ) : (
              <button
                type="button"
                className="send composer-send"
                onClick={submit}
                disabled={(!draft.trim() && !hasAttachments) || !!readOnly || (chat.busy && hasAttachments)}
                title={chat.busy ? (hasAttachments ? '返答の途中は添付を送れません' : '追記を送信') : '送信'}
                aria-label={chat.busy ? '追記を送信' : '送信'}
              >
                <ArrowUp />
              </button>
            )}
          </div>
        </div>
        <div className="composer-below">
          <ModeButton
            mode={props.run.permissionMode}
            disabled={!!readOnly}
            onChange={(permissionMode) => props.onRunChange({ permissionMode })}
          />
          {props.folderControl &&
            (props.folderControl.onClick && !readOnly ? (
              <button
                type="button"
                className="pill branch-pill"
                onClick={props.folderControl.onClick}
                title={props.folderControl.title}
                aria-label={`作業フォルダ：${props.folderControl.label}（押すと変更）`}
              >
                <Folder className="s" />
                <span className="mono">{props.folderControl.label}</span>
                <ChevronDown className="s chev" />
              </button>
            ) : (
              <span className="pill branch-pill" title={props.folderControl.title}>
                <Folder className="s" />
                <span className="mono">{props.folderControl.label}</span>
              </span>
            ))}
          {props.branchControl &&
            (props.branchControl.onClick && !readOnly ? (
              <button
                type="button"
                className={`pill branch-pill${props.branchControl.warn ? ' warn' : ''}`}
                onClick={props.branchControl.onClick}
                title={props.branchControl.title}
                aria-label={`作業ブランチ：${props.branchControl.label}（押すと変更）`}
              >
                <GitBranch className="s" />
                <span className="mono">{props.branchControl.label}</span>
                <ChevronDown className="s chev" />
              </button>
            ) : (
              <span className="pill branch-pill" title={props.branchControl.title}>
                <GitBranch className="s" />
                <span className="mono">{props.branchControl.label}</span>
              </span>
            ))}
          <span className="spacer" />
          <ModelButton
            run={props.run}
            agentLabel={props.agentLabel}
            agent={props.agent}
            models={props.models}
            agyModels={props.agyModels}
            agents={props.agents}
            onAgentChange={props.onAgentChange}
            hasConversation={chat.items.some((i) => i.kind === 'user')}
            agentIcon={props.agentIcon}
            disabled={!!readOnly}
            onChange={props.onRunChange}
          />
          {usage && remaining !== undefined && (
            <span style={{ position: 'relative' }} ref={contextRef}>
              <button
                type="button"
                className={`pill tone ${contextTone(usage.ratio, swapAt)}`}
                onClick={() => setContextOpen((o) => !o)}
                aria-expanded={contextOpen}
                title={
                  remaining > 0
                    ? `コンテキスト ${percent(usage.ratio)}（切り替えまで ${percent(remaining)}）。押すと詳細`
                    : 'コンテキスト：次の送信で切り替え。押すと詳細'
                }
                aria-label="コンテキストの使用量"
              >
                <ContextBar ratio={usage.ratio} threshold={swapAt} />
              </button>
              {contextOpen && <ContextPopover usage={usage} threshold={swapAt} />}
            </span>
          )}
        </div>
      </div>
    </section>
  );
}

/** 文をクリップボードに写すボタン（メッセージにマウスを載せると出る） */
function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="copy-btn"
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        });
      }}
      title={copied ? 'コピーしました' : 'コピー'}
      aria-label="コピー"
    >
      {copied ? <Check className="s" /> : <Copy className="s" />}
    </button>
  );
}
