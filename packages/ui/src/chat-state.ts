/**
 * チャット画面の状態。エンジンのイベントを受けて、画面に並べる項目を組み立てる（純粋な関数）。
 */
import { QUESTION_TOOL } from './questions.ts';
import type { BackgroundTask, ContextUsage, HostThreadEvent, LogEntry, Plan, ToolImage } from '@iolite/engine';
import { toolLabel } from './format.ts';
import { addReport, endForeground, type SubagentRun, syncBackground, updateSubagent } from './subagents.ts';

/** 発言に添えた添付の見え方（プレビューはこの端末で送ったものだけ） */
export interface AttachedView {
  name: string;
  kind?: 'image' | 'file';
  preview?: string;
}

export type ChatItem =
  /** from：ほかのスレッドからの質問なら、そのスレッド */
  | { kind: 'user'; id: string; text: string; attachments?: AttachedView[]; from?: string }
  | { kind: 'assistant'; id: string; text: string; streaming: boolean }
  | {
      kind: 'tool';
      id: string;
      name: string;
      input: unknown;
      result?: string;
      isError?: boolean;
      /** 結果の画像（スクリーンショットなど。画面に出すだけで、保存はしない） */
      images?: ToolImage[];
      /** 終わった（結果が届かなくても）。履歴から読んだもの・返答が終わったときに結果のなかったもの */
      done?: boolean;
    }
  | {
      kind: 'permission';
      id: string;
      toolName: string;
      input: unknown;
      description?: string;
      resolved?: 'allow' | 'deny';
      /** 質問への答え（質問の文 → 答え） */
      answers?: Record<string, string>;
    }
  /** やることリスト（update_plan）。その返答の終わりにカードとして残す */
  | { kind: 'plan'; id: string; plan: Plan }
  /** 思考の要約（考えている間は少しずつ伸び、終わったら畳む） */
  | {
      kind: 'thinking';
      id: string;
      text: string;
      streaming: boolean;
      /** 考え始めた・終えた時刻（ミリ秒） */
      startedAt: number;
      endedAt?: number;
      /** 思考に使ったトークンの見積もり */
      tokens?: number;
    }
  | { kind: 'notice'; id: string; text: string; tone: 'info' | 'warn' | 'error'; hint?: string; action?: 'login' };

export interface ChatState {
  items: ChatItem[];
  /** 返答中（要約の更新・入れ替えも含む） */
  busy: boolean;
  /** 考え中（まだ文字が届いていない） */
  thinking: boolean;
  /** 入力を組み立てている途中のツールの名前（長いファイルを書いているときなど。そろうと操作の行になる） */
  preparing?: string;
  /** 裏で動いている作業（バックグラウンドのコマンドなど。返答が終わっても続き、終わると続きの返答が始まる） */
  background?: BackgroundTask[];
  /** サブエージェントに任せた作業（アプリを開いている間だけ。保存はしない） */
  subagents?: SubagentRun[];
  /** 返答は終わり、裏で要約の更新・入れ替えをしている（busy が解けるまで） */
  wrappingUp?: boolean;
  /** いまの返答を始めた時刻（ミリ秒。作業の様子の経過時間に使う） */
  turnStartedAt?: number;
  context?: ContextUsage;
  historyLoaded: boolean;
  /** 返答の途中に送って、まだ取り込まれていない発言（入力欄の上に出す） */
  queued: { id: string; text: string }[];
  /** 項目の ID を振るための通し番号 */
  seq: number;
}

export const initialChat: ChatState = { items: [], busy: false, thinking: false, historyLoaded: false, queued: [], seq: 0 };

export type ChatAction =
  | { type: 'history'; entries: readonly LogEntry[] }
  /** ほかの端末で進んだ会話に置き換える（返答の途中・まだ開いていない会話はそのまま） */
  | { type: 'history_refreshed'; entries: readonly LogEntry[]; plan?: Plan }
  | { type: 'local_user'; text: string; attachments?: AttachedView[] }
  | { type: 'event'; event: HostThreadEvent }
  | { type: 'permission_resolved'; requestId: string; behavior: 'allow' | 'deny'; answers?: Record<string, string> }
  /** 開いたスレッドに保存されているやることリスト（履歴を読んだあとに、まだカードがなければ足す） */
  | { type: 'plan_loaded'; plan: Plan };

/** 返答中の項目（文字が流れてきている途中のもの）を締める */
function finishStreaming(items: ChatItem[]): ChatItem[] {
  const last = items.at(-1);
  if (last?.kind === 'assistant' && last.streaming) return [...items.slice(0, -1), { ...last, streaming: false }];
  return items;
}

/** 考え終わった：流れている思考の項目を締める */
function finishThinking(items: ChatItem[]): ChatItem[] {
  const last = items.findLast((i) => i.kind === 'thinking');
  if (!last || last.kind !== 'thinking' || !last.streaming) return items;
  return items.map((i) => (i === last ? { ...last, streaming: false, endedAt: Date.now() } : i));
}

/** 届いても、いましていることは変わらないイベント */
const KEEPS_PHASE = new Set([
  'background_tasks', 'subagent', 'plan_updated', 'thread_updated', 'run_settings', 'mode_changed', 'rate_limit', 'stderr', 'summary_updated',
  'session_swapped', 'queued', 'queued_cancelled', 'permission_answered', 'permission_cancelled', 'tool_result', 'thinking_tokens',
]);

/** 中身が届いたら（文字・操作・許可・終わり）思考は終わり */
const ENDS_THINKING = new Set(['text_delta', 'assistant_text', 'tool_preparing', 'tool_call', 'permission_request', 'turn_completed', 'busy', 'exited', 'error']);

/** 返答が終わったら、結果の届かなかった操作も「終わった」にする（止めた・断ったときなど） */
function finishTools(items: ChatItem[]): ChatItem[] {
  if (!items.some((i) => i.kind === 'tool' && i.result === undefined && !i.done)) return items;
  return items.map((i) => (i.kind === 'tool' && i.result === undefined && !i.done ? { ...i, done: true } : i));
}

function push(state: ChatState, make: (id: string) => ChatItem, items = state.items, prefix = 'i'): ChatState {
  const seq = state.seq + 1;
  return { ...state, seq, items: [...items, make(`${prefix}${seq}`)] };
}

/** ログから項目を作る（ID は h1, h2…。届いたイベントの i1, i2… とぶつからない） */
function fromHistory(entries: readonly LogEntry[]): ChatItem[] {
  let state: ChatState = initialChat;
  for (const e of entries) {
    const make = (id: string): ChatItem =>
      e.role === 'tool'
        ? { kind: 'tool', id, name: e.name, input: e.input, isError: e.isError, done: true }
        : e.role === 'user'
          ? { kind: 'user', id, text: e.text, ...(e.attachments?.length ? { attachments: e.attachments.map((name) => ({ name })) } : {}) }
          : e.role === 'notice'
            ? { kind: 'notice', id, text: e.text, tone: 'info' }
            : { kind: 'assistant', id, text: e.text, streaming: false };
    state = push(state, make, state.items, 'h');
  }
  return state.items;
}

function answered(state: ChatState, requestId: string, behavior: 'allow' | 'deny', answers?: Record<string, string>): ChatState {
  return {
    ...state,
    items: state.items.map((item) => (item.kind === 'permission' && item.id === requestId ? { ...item, resolved: behavior, ...(answers ? { answers } : {}) } : item)),
  };
}

function onEvent(state0: ChatState, e: HostThreadEvent): ChatState {
  let state = ENDS_THINKING.has(e.type) ? { ...state0, items: finishThinking(state0.items) } : state0;
  if ((state.preparing !== undefined || state.wrappingUp) && !KEEPS_PHASE.has(e.type)) {
    state = { ...state, preparing: undefined, wrappingUp: undefined };
  }
  switch (e.type) {
    case 'busy':
      return e.busy
        ? { ...state, busy: true, turnStartedAt: state.busy ? state.turnStartedAt : Date.now() }
        : { ...state, busy: false, thinking: false, queued: [], items: finishTools(finishStreaming(state.items)), ...(state.subagents ? { subagents: endForeground(state.subagents) } : {}) };
    case 'user_message':
      // ほかの端末から送られた発言
      return push(
        { ...state, busy: true, turnStartedAt: state.turnStartedAt && state.busy ? state.turnStartedAt : Date.now() },
        (id) => ({ kind: 'user', id, text: e.text, ...(e.attachments?.length ? { attachments: e.attachments.map((name) => ({ name })) } : {}) }),
        finishStreaming(state.items),
      );
    case 'background_tasks':
      return {
        ...state,
        background: e.tasks.length > 0 ? e.tasks : undefined,
        ...(state.subagents ? { subagents: syncBackground(state.subagents, e.tasks) } : {}),
      };
    case 'subagent': {
      const subagents = updateSubagent(state.subagents ?? [], e.id, e.update);
      // 裏の作業の一覧は、始まりの知らせより先に届く
      return { ...state, subagents: state.background && e.update.kind === 'started' ? syncBackground(subagents, state.background) : subagents };
    }
    case 'permission_cancelled':
      return answered(state, e.requestId, 'deny');
    case 'permission_answered':
      return answered(state, e.requestId, e.behavior, e.answers);
    case 'resync': {
      // いまの全体で置き換え、返答の途中なら、そこまでの経過を並べ直す
      let next: ChatState = { ...initialChat, historyLoaded: true, items: fromHistory(e.entries), seq: state.seq, context: state.context, background: e.background, ...(state.subagents ? { subagents: state.subagents } : {}) };
      if (e.plan) next.items = [...next.items, { kind: 'plan', id: 'plan', plan: e.plan }];
      if (e.live) {
        next = { ...next, busy: true, turnStartedAt: e.live.startedAt };
        for (const event of e.live.events) next = onEvent(next, event);
      }
      return next;
    }
    case 'external_message':
      return push(state, (id) => ({ kind: 'user', id, text: e.text, from: e.from }), finishStreaming(state.items));
    case 'queued':
      return { ...state, queued: [...state.queued, { id: e.id, text: e.text }] };
    case 'queued_cancelled':
      return { ...state, queued: state.queued.filter((q) => q.id !== e.id) };
    case 'queued_consumed': {
      // 取り込まれたところで、作者の発言として会話に出す
      const rest = { ...state, queued: state.queued.filter((q) => q.id !== e.id), thinking: true };
      return push(rest, (id) => ({ kind: 'user', id, text: e.text }), finishStreaming(state.items));
    }
    case 'requesting':
      return { ...state, thinking: true };
    case 'thinking': {
      const last = state.items.at(-1);
      if (last?.kind === 'thinking' && last.streaming) return { ...state, thinking: true };
      return push({ ...state, thinking: true }, (id) => ({ kind: 'thinking', id, text: '', streaming: true, startedAt: Date.now() }), finishStreaming(state.items));
    }
    case 'thinking_delta': {
      const last = state.items.at(-1);
      if (last?.kind === 'thinking' && last.streaming) {
        return { ...state, thinking: true, items: [...state.items.slice(0, -1), { ...last, text: last.text + e.text }] };
      }
      return push({ ...state, thinking: true }, (id) => ({ kind: 'thinking', id, text: e.text, streaming: true, startedAt: Date.now() }), finishStreaming(state.items));
    }
    case 'plan_updated': {
      // 今回の返答（最後の作者の発言より後ろ）にカードがあれば差し替え、なければ足す
      const start = state.items.findLastIndex((i) => i.kind === 'user');
      const index = state.items.findLastIndex((i, n) => n > start && i.kind === 'plan');
      if (index >= 0) {
        const item = state.items[index]!;
        return { ...state, items: state.items.map((it, n) => (n === index && item.kind === 'plan' ? { ...item, plan: e.plan } : it)) };
      }
      return push(state, (id) => ({ kind: 'plan', id, plan: e.plan }), finishStreaming(state.items));
    }
    case 'thinking_tokens': {
      const last = state.items.at(-1);
      if (last?.kind === 'thinking' && last.streaming) {
        return { ...state, items: [...state.items.slice(0, -1), { ...last, tokens: e.tokens }] };
      }
      return state;
    }
    case 'text_delta': {
      const last = state.items.at(-1);
      if (last?.kind === 'assistant' && last.streaming) {
        return {
          ...state,
          thinking: false,
          items: [...state.items.slice(0, -1), { ...last, text: last.text + e.text }],
        };
      }
      return push({ ...state, thinking: false }, (id) => ({ kind: 'assistant', id, text: e.text, streaming: true }));
    }
    case 'assistant_text': {
      // 流れてきた文字を、そろった本文で置き換える
      const last = state.items.at(-1);
      if (last?.kind === 'assistant' && last.streaming) {
        return {
          ...state,
          thinking: false,
          items: [...state.items.slice(0, -1), { ...last, text: e.text, streaming: false }],
        };
      }
      return push({ ...state, thinking: false }, (id) => ({ kind: 'assistant', id, text: e.text, streaming: false }));
    }
    case 'tool_preparing':
      return { ...state, thinking: false, preparing: e.name };
    case 'tool_call':
      return push(
        { ...state, thinking: false },
        (id) => ({ kind: 'tool', id: e.toolUseId || id, name: e.name, input: e.input }),
        finishStreaming(state.items),
      );
    case 'tool_result':
      return {
        ...state,
        items: state.items.map((item) =>
          item.kind === 'tool' && item.id === e.toolUseId
            ? { ...item, result: e.content, isError: e.isError, ...(e.images?.length ? { images: e.images } : {}) }
            : item,
        ),
        ...(state.subagents ? { subagents: addReport(state.subagents, e.toolUseId, e.content) } : {}),
      };
    case 'permission_request':
      return push(
        state,
        () => ({
          kind: 'permission',
          id: e.requestId,
          toolName: e.toolName,
          input: e.input,
          description: e.description,
        }),
        finishStreaming(state.items),
      );
    case 'turn_completed': {
      const next = {
        ...state,
        thinking: false,
        wrappingUp: true,
        items: finishTools(finishStreaming(state.items)),
        context: e.contextUsage ?? state.context,
      };
      if (!e.isError) return next;
      // CLI がログインしていない：英語の文言の代わりに案内を出す
      if (/not logged in|please run \/login/i.test(e.resultText)) {
        return push(next, (id) => ({
          kind: 'notice',
          id,
          tone: 'error',
          text: 'Claude Code にログインしていません',
          hint: 'ログイン後に、もう一度送信',
          action: 'login',
        }));
      }
      const text = e.resultText || '返答を停止';
      return push(next, (id) => ({ kind: 'notice', id, text, tone: e.resultText ? 'error' : 'info' }));
    }
    case 'interrupted':
      return push(state, (id) => ({ kind: 'notice', id, text: '中断しました', tone: 'info' }));
    case 'session_swapped':
      return push(state, (id) =>
        e.summaryUpdated
          ? {
              kind: 'notice',
              id,
              tone: 'info',
              text: e.reason === 'import' ? '取り込んだ会話を要約し、新しいセッションに切り替え' : '新しいセッションに切り替え（要約を引き継ぎ）',
              ...(e.stopped ? { hint: `途中で止まった作業：${e.stopped.join('、')}` } : {}),
            }
          : {
              kind: 'notice',
              id,
              tone: 'warn',
              text: '新しいセッションに切り替え（要約は未更新）',
              hint: `直前のやりとりが引き継がれていない可能性があります${e.stopped ? `。途中で止まった作業：${e.stopped.join('、')}` : ''}`,
            },
      );
    case 'thread_updated':
      return { ...state, context: e.thread.lastContext ?? state.context };
    case 'error':
      return push(state, (id) => ({ kind: 'notice', id, text: e.message, tone: 'error' }));
    case 'exited':
      return push(state, (id) => ({
        kind: 'notice',
        id,
        text: `エージェントが終了しました（コード ${e.code}）`,
        tone: 'error',
        hint: '次の送信で、要約から再開します',
      }));
    default:
      return state;
  }
}

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case 'history':
      // 履歴を読む前に届いたイベントがあれば、後ろに残す
      return { ...state, historyLoaded: true, items: [...fromHistory(action.entries), ...state.items] };
    case 'history_refreshed': {
      if (!state.historyLoaded || state.busy) return state;
      const items = fromHistory(action.entries);
      if (action.plan) items.push({ kind: 'plan', id: 'plan', plan: action.plan });
      return { ...state, items };
    }
    case 'local_user':
      return push({ ...state, busy: true, turnStartedAt: Date.now() }, (id) => ({
        kind: 'user',
        id,
        text: action.text,
        ...(action.attachments?.length ? { attachments: action.attachments } : {}),
      }));
    case 'event':
      return onEvent(state, action.event);
    case 'permission_resolved':
      return answered(state, action.requestId, action.behavior, action.answers);
    case 'plan_loaded':
      if (state.items.some((i) => i.kind === 'plan')) return state;
      return push(state, (id) => ({ kind: 'plan', id, plan: action.plan }), state.items, 'h');
  }
}

/** 許可を待っている項目の数（一覧のバッジに使う） */
export function pendingPermissions(state: ChatState | undefined): number {
  return state?.items.filter((i) => i.kind === 'permission' && !i.resolved).length ?? 0;
}

/** 待っているのが、許可ではなく質問への答えだけか */
export function onlyQuestions(state: ChatState | undefined): boolean {
  const waiting = state?.items.filter((i) => i.kind === 'permission' && !i.resolved) ?? [];
  return waiting.length > 0 && waiting.every((i) => i.kind === 'permission' && i.toolName === QUESTION_TOOL);
}

/** スレッドごとのチャットの状態をまとめて持つ */
export type ChatsState = Record<string, ChatState>;

export function chatsReducer(state: ChatsState, action: { threadId: string; action: ChatAction }): ChatsState {
  const current = state[action.threadId] ?? initialChat;
  return { ...state, [action.threadId]: chatReducer(current, action.action) };
}

type ToolItem = Extract<ChatItem, { kind: 'tool' }>;

/** 結果がまだで、終わってもいない操作（履歴から読んだもの・止めたものは終わった扱い） */
export const isToolPending = (item: ToolItem) => item.result === undefined && !item.isError && !item.done;

/** 続けて並ぶと同時に動く操作（読むだけのものとサブエージェント） */
const PARALLEL_TOOLS = new Set(['Read', 'Grep', 'Glob', 'WebFetch', 'WebSearch', 'Task', 'Agent']);

/**
 * まとめて頼まれた操作のうち、いま実行中とみなすものの ID。残りは順番待ち。
 * CLI は実行の始まりを知らせてこないので、終わっていない先頭のものを実行中とし、
 * 先頭から同時に動く種類が続いていれば、それらも実行中とする
 */
export function runningToolIds(items: readonly ToolItem[]): Set<string> {
  const pending = items.filter(isToolPending);
  const ids = new Set<string>();
  for (const [i, item] of pending.entries()) {
    if (i > 0 && !PARALLEL_TOOLS.has(item.name)) break;
    ids.add(item.id);
    if (!PARALLEL_TOOLS.has(item.name)) break;
  }
  return ids;
}

export interface Activity {
  /** いましていること（「考え中」「書き込みの準備中」など） */
  phase: string;
  /** やることリストで進行中の項目 */
  step?: string;
}

/**
 * 会話の末尾に出す、いましていること。
 * 操作の行・思考の欄・流れている文字・許可の確認など、動きの見えるものがほかにあるときは出さない
 */
export function currentActivity(state: ChatState): Activity | undefined {
  if (!state.busy) return undefined;
  const turn = state.items.slice(state.items.findLastIndex((i) => i.kind === 'user') + 1);
  if (turn.some((i) => (i.kind === 'permission' && !i.resolved) || (i.kind === 'tool' && isToolPending(i)))) return undefined;
  const plan = turn.findLast((i) => i.kind === 'plan');
  const step = plan?.kind === 'plan' ? plan.plan.items.find((i) => i.status === 'in_progress')?.content : undefined;
  const as = (phase: string): Activity => (step ? { phase, step } : { phase });
  if (state.wrappingUp) return { phase: '引き継ぎを整理中' };
  if (state.preparing !== undefined) return as(state.preparing ? `${toolLabel(state.preparing)}の準備中` : '操作の準備中');
  const last = turn.at(-1);
  if ((last?.kind === 'assistant' || last?.kind === 'thinking') && last.streaming) return undefined;
  return as(!last && !state.thinking ? '準備中' : '考え中');
}
