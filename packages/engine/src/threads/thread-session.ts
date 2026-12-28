import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  type AgentEvent,
  type AgentSession,
  type Attachment,
  type BackgroundTask,
  DEFAULT_RUN_SETTINGS,
  type AgentKind,
  type ImageInput,
  type PermissionDecision,
  type RateLimitWindow,
  type RunSettings,
} from '../agents/types.ts';
import { takeGitSnapshot } from './git-state.ts';
import { formatPlan, type Plan } from './plan.ts';
import { INTERRUPTED_TEXT, lastTurns, type LogEntry } from './log.ts';
import { buildResumePacket, recentTurnCount, withTurnReminder } from './resume-packet.ts';
import { type Rules, rulesSection } from './rules.ts';
import { DEFAULT_SUMMARY_LIMIT } from './summary.ts';
import type { ThreadMeta, ThreadState, ThreadStore } from './thread-store.ts';

export interface ThreadSessionSettings {
  /** コンテキストの使用率がこれ以上になったらセッションを入れ替える（0〜1） */
  swapThreshold: number;
  /**
   * 使ったトークンがこれ以上になっても入れ替える。
   * コンテキストの大きいモデル（100万など）では割合だけだと遅すぎ、操作のたびに全部を読み直す分の消費が増える
   */
  swapTokens: number;
  /** 再開パケットに入れる直近の往復の数 */
  recentTurns: number;
  /** 要約の更新からこの往復が過ぎたら、要約の更新を頼む */
  summaryEveryTurns: number;
  /** 要約の上限（文字数） */
  summaryLimit: number;
  /** 中断のあと、ひとこと返させる前に待つ時間（ミリ秒）。この間に次の発言が来たら、そちらに答えさせる */
  stopGraceMs: number;
}

export const DEFAULT_THREAD_SETTINGS: ThreadSessionSettings = {
  swapThreshold: 0.4,
  swapTokens: 200_000,
  recentTurns: 3,
  summaryEveryTurns: 10,
  summaryLimit: DEFAULT_SUMMARY_LIMIT,
  stopGraceMs: 1500,
};

/** MCP サーバー iolite の道具（エージェントからは mcp__iolite__<名前> に見える） */
export const IOLITE_TOOLS = {
  writeHandover: 'mcp__iolite__write_handover',
  readThreadLog: 'mcp__iolite__read_thread_log',
  readProjectNotes: 'mcp__iolite__read_project_notes',
  proposeRule: 'mcp__iolite__propose_rule',
  updatePlan: 'mcp__iolite__update_plan',
  showVisual: 'mcp__iolite__show_visual',
  listThreads: 'mcp__iolite__list_threads',
  readThread: 'mcp__iolite__read_thread',
  askThread: 'mcp__iolite__ask_thread',
} as const;

/** エージェントを起動するときに渡すもの */
export interface AgentLaunch {
  /** 担当するエージェント */
  agent: AgentKind;
  cwd: string;
  /** 再開パケットを書いたファイル */
  appendSystemPromptFile: string;
  /** MCP サーバー iolite の設定ファイル */
  mcpConfigPath: string;
  /** 確認なしで使わせる道具 */
  allowedTools: string[];
  /** 権限のモード・モデル・思考の量 */
  run: RunSettings;
  /** 作業フォルダのほかに読んでよいフォルダ（添付の置き場） */
  addDirs: string[];
  /** セッションの表示名（セッションの一覧に出る名前。「Iolite：プロジェクト／スレッド名」） */
  sessionName?: string;
  /** 取り込んだスレッドの最初のセッション：この Claude のセッションを、写しとして続きから開く */
  resumeSessionId?: string;
  forkSession?: boolean;
}

export type AgentFactory = (launch: AgentLaunch) => AgentSession;

export type SwapReason = 'context' | 'task_boundary' | 'manual' | 'import';

export type ThreadEvent =
  | AgentEvent
  /** セッションを入れ替えた（作者には同じ会話が続いて見える） */
  | { type: 'session_swapped'; reason: SwapReason; summaryUpdated: boolean; /** 入れ替えと一緒に止まった裏の作業 */ stopped?: string[] }
  /** 要約を更新した */
  | { type: 'summary_updated' }
  /** やることリストが変わった */
  | { type: 'plan_updated'; plan: Plan }
  /** 返答の途中に送った発言を、待ちに入れた */
  | { type: 'queued'; id: string; text: string }
  /** 待ちの発言をエージェントが受け取った（ここから会話に出す） */
  | { type: 'queued_consumed'; id: string; text: string }
  /** 待ちの発言を取り下げた */
  | { type: 'queued_cancelled'; id: string; text: string }
  /** 作者が返答を中断した */
  | { type: 'interrupted' }
  /** 権限のモード・モデル・思考の量が変わった */
  | { type: 'run_settings'; run: RunSettings };

export interface ThreadSessionOptions {
  threads: ThreadStore;
  threadId: string;
  /** エージェントの作業フォルダ（作業場所の worktree、なければプロジェクトのルート） */
  cwd: string;
  /** プロジェクトのルート（.env から伏せ字の値を集める） */
  projectRoot: string;
  /** MCP サーバー iolite の起動方法 */
  mcpServer: { command: string; args: string[]; env?: Record<string, string> };
  createAgent: AgentFactory;
  /** 再開パケットなどの一時ファイルの置き場（端末ローカル。セーブデータには入れない） */
  runtimeDir: string;
  /** iolite の道具のほかに、確認なしで使わせる道具（ブラウザペインの道具など） */
  extraAllowedTools?: readonly string[];
  /** セッションの表示名の前に付けるもの（「Iolite：himabi／」）。後ろにスレッドのタイトルを付ける */
  sessionNamePrefix?: string;
  settings?: Partial<ThreadSessionSettings>;
  /** 引き継ぎに足す説明（タスクの決まりなど） */
  extraSection?: string;
  /** 共通ルールとプロジェクトの決まりごとを読む */
  rules?: () => Promise<Rules>;
  /** エージェントのセッションの記録がこの端末に残っているか（残っていれば、開き直したときに続きから開く） */
  sessionExists?: (sessionId: string, cwd: string) => boolean;
  /** 裏の作業が終わって、エージェントが自分から続きの返答を始めた（receiveFollowUp を呼んで受け取る） */
  onFollowUp?: () => void;
}

/** 閉じたセッションの控え（端末ローカル。セーブデータには入れない） */
interface SessionRecord {
  sessionId: string;
  agent: AgentKind;
  cwd: string;
  /** このセッションが知っている往復の数。ほかの端末で進んでいれば合わない */
  turns: number;
  used: number;
  at: string;
  /** このセッションに渡してある決まり */
  rules: string;
}

/** 前のやりとりがエージェント側に取り置かれている（続きを安く読める）とみなす時間 */
const CACHED_MS = 55 * 60_000;
/** 取り置きが切れていても、これより小さく1日以内なら続きから開く（正確さを取る） */
const SMALL_SESSION = 80_000;
const REOPEN_MS = 24 * 60 * 60_000;

/** 控えのセッションを続きから開いてよいか */
export function canReopen(
  record: Pick<SessionRecord, 'agent' | 'cwd' | 'turns' | 'used' | 'at'>,
  now: { agent: AgentKind; cwd: string; turns: number; time: number },
): boolean {
  if (record.agent !== 'claude-code' || record.agent !== now.agent || record.cwd !== now.cwd || record.turns !== now.turns) return false;
  const age = now.time - new Date(record.at).getTime();
  return age >= 0 && (age < CACHED_MS || (age < REOPEN_MS && record.used <= SMALL_SESSION));
}

const REOPENED_NOTE =
  '（Iolite より：セッションを開き直し、同じ会話の続きから再開しました。裏で動かしていたコマンドや開発サーバーは止まっていることがあります。必要なときだけ確かめてください）';

interface TurnResult {
  completed?: Extract<AgentEvent, { type: 'turn_completed' }>;
  assistantText: string;
  summaryWritten: boolean;
  exited: boolean;
  /** 文や操作が1つでも届いた */
  started: boolean;
  /** 作者が中断した。answer なら、エージェントにひとこと返させる */
  stopped?: { answer: boolean };
}

const STOP_REQUEST =
  '（Iolite より：作者がいまの返答を中断しました。作業は再開せず、道具も使わないでください。' +
  '止めたことと、どこまで進んでいたかを短く伝え、どうするかを1〜2文で尋ねてください。中断の理由は決めつけないでください）';

/** 裏の作業があるとき、要約の更新・入れ替えを待つ往復の数（開発サーバーのように終わらないものもあるので、ずっとは待たない） */
const BACKGROUND_GRACE_TURNS = 3;

/** サブエージェントは必ず終わるので、終わるまで入れ替えを待つ。ただし使用率がここまで来たら、あふれる前に入れ替える */
const SUBAGENT_WAIT_LIMIT = 0.8;

/** 要約に何を残すか（要約を頼むときに添える） */
const SUMMARY_GUIDE =
  '次のセッションはこの要約と直近の会話しか知りません。決定事項は、まだ効いているものを落とさず、理由も短く添えてください。' +
  '作者の好みや断ったこと、試してだめだったこと、保留にしたこと、未確認のことも残してください。終わった細かい手順は1行に縮めてください。' +
  '共通ルール・プロジェクトの決まりごとに書いてあることは繰り返さなくて構いません。';

/** 裏で頼む要約の更新（作者には見せない） */
const SUMMARY_REQUEST =
  '（Iolite より）要約を更新してください。iolite の write_handover で、前回から変わった項目だけを渡してください。' +
  '1行目の「今やっていること」は必ず今の状態に合わせ、「（なし）」のままの項目は分かる範囲で埋めてください。' +
  SUMMARY_GUIDE +
  '返事は「更新しました」の一言だけで十分です。';

/** 取り込んだセッションの最初の返答のあとに頼む要約（以降は要約から続ける） */
const IMPORT_SUMMARY_REQUEST =
  '（Iolite より）この会話は、これから Iolite で続けます。次のセッションが続きから作業できるように、' +
  'これまでの会話全体を振り返って、iolite の write_handover で要約を書いてください（目的・決定事項・進捗・次にやること・未解決）。' +
  SUMMARY_GUIDE +
  '返事は「更新しました」の一言だけで十分です。';

const SWAP_REQUEST =
  '（Iolite より）まもなくこのセッションを入れ替えます。次のセッションが続きから作業できるように、' +
  'iolite の write_handover で要約を更新してください（変わった項目と、「（なし）」のままの項目）。' +
  SUMMARY_GUIDE +
  '返事は「更新しました」の一言だけで十分です。';

/** 入れ替えで止まる作業があるとき、要約の依頼に添える */
const stoppingNote = (tasks: readonly BackgroundTask[]) =>
  tasks.length === 0
    ? ''
    : `\n\nいま裏で動いている次の作業は、入れ替えと一緒に止まります。止まること・どこまで進んだか・続きの頼み方を、要約の「次にやること」に書いてください：\n${tasks
        .map((t) => `- ${t.kind === 'agent' ? 'サブエージェント' : 'コマンド'}：${t.description}`)
        .join('\n')}`;

/** 添付の置き場に置くときの名前（パスに使えない文字を避ける） */
const safeName = (name: string) =>
  [...name].map((c) => (c.charCodeAt(0) < 0x20 || '\\/:*?"<>|'.includes(c) ? '_' : c)).join('').slice(-120) || 'file';

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/**
 * スレッド1つ分のセッション管理。
 * セッションは短く使い捨て、記憶（要約・ログ）はセーブデータに置く。作者から見ると同じ会話が続いているだけに見える。
 */
export class ThreadSession {
  readonly #opts: ThreadSessionOptions;
  readonly #settings: ThreadSessionSettings;
  readonly #listeners = new Set<(e: ThreadEvent) => void>();
  #agent: AgentSession | undefined;
  /** 動いているセッションに当ててある設定 */
  #applied: RunSettings | undefined;
  /** 動いているエージェントのセッションの ID */
  #sessionId: string | undefined;
  /** 動いているセッションに渡してある決まり */
  #givenRules = '';
  /** 次の発言に1回だけ添える知らせ */
  #notice: string | undefined;
  #busy = false;
  /** ターンを動かしている間（届いたイベントは、そのターンのもの） */
  #turnActive = false;
  /** 裏で動いている作業。動いているセッションで一度も動かしていなければ undefined */
  #background: readonly BackgroundTask[] | undefined;
  /** ターンの外で始まった続きの返答の、受け取るまでの取り置き */
  #followUp: AgentEvent[] | undefined;
  /** 裏の作業のために、要約の更新・入れ替えを待ち始めた往復 */
  #deferredFrom: number | undefined;
  /** 返答の途中に送った発言（sent：エージェントに渡し済み。受け取られるまで残す） */
  readonly #queued = new Map<string, { text: string; sent: boolean }>();
  /** 見えるターンの途中なら、待ちの発言をすぐ渡す先 */
  #liveTurn: { agent: AgentSession; turn?: number; release(): void } | undefined;
  /** state.json の読み書きを順番に行う（返答中の切り替えと、ターンの終わりの保存がぶつからないように） */
  #stateQueue: Promise<unknown> = Promise.resolve();

  constructor(options: ThreadSessionOptions) {
    this.#opts = options;
    this.#settings = { ...DEFAULT_THREAD_SETTINGS, ...options.settings };
  }

  get settings(): Readonly<ThreadSessionSettings> {
    return this.#settings;
  }

  /** 裏で動いている作業（コマンド・サブエージェント）がある */
  get hasBackground(): boolean {
    return (this.#background?.length ?? 0) > 0;
  }

  /** 返答の途中か（要約の更新・入れ替えも含む） */
  get busy(): boolean {
    return this.#busy;
  }

  /** 今、裏でセッションが動いているか */
  get hasLiveSession(): boolean {
    return this.#agent !== undefined;
  }

  /** エージェントが自分から始めた、まだ受け取っていない返答があるか */
  get hasFollowUp(): boolean {
    return this.#followUp !== undefined;
  }

  on(listener: (e: ThreadEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #emit(e: ThreadEvent) {
    for (const l of this.#listeners) l(e);
  }

  /** このスレッドの添付の置き場（端末ローカル。セーブデータには入れない） */
  get attachmentsDir(): string {
    return path.join(this.#opts.runtimeDir, this.#opts.threadId, 'attachments');
  }

  /**
   * 添付を置き場に写す。画像は送るために読み込み、ファイルは場所を渡す（Claude が Read で読む）。
   * 画像も写しておくので、この端末では Claude があとから見直せる
   */
  async #placeAttachments(
    turn: number,
    attachments: readonly Attachment[],
  ): Promise<{ images: ImageInput[]; files: { name: string; path: string }[] }> {
    const images: ImageInput[] = [];
    const files: { name: string; path: string }[] = [];
    if (attachments.length === 0) return { images, files };
    const dir = this.attachmentsDir;
    await mkdir(dir, { recursive: true });
    for (const [i, a] of attachments.entries()) {
      const target = path.join(dir, `${turn}-${i + 1}-${safeName(a.name)}`);
      await copyFile(a.path, target);
      if (a.kind === 'image' && a.mediaType) {
        images.push({ mediaType: a.mediaType, data: (await readFile(target)).toString('base64') });
      } else {
        files.push({ name: a.name, path: target });
      }
    }
    return { images, files };
  }

  /** state.json を読んで書き換える。順番に行う */
  #mutateState(fn: (state: ThreadState) => ThreadState): Promise<ThreadState> {
    const { threads, threadId } = this.#opts;
    const run = this.#stateQueue.then(async () => {
      const next = fn(await threads.state(threadId));
      await threads.saveState(threadId, next);
      return next;
    });
    this.#stateQueue = run.catch(() => undefined);
    return run;
  }

  /**
   * 権限のモード・モデル・思考の量を変える。
   * モードは動いているセッションにすぐ伝え、モデルと思考の量は次の送信から当てる。
   */
  async updateRun(patch: Partial<RunSettings>): Promise<RunSettings> {
    const state = await this.#mutateState((s) => ({ ...s, run: { ...s.run!, ...patch } }));
    const run = state.run!;
    if (this.#agent && this.#applied && patch.permissionMode && patch.permissionMode !== this.#applied.permissionMode) {
      await this.#agent.setPermissionMode?.(patch.permissionMode);
      this.#applied = { ...this.#applied, permissionMode: patch.permissionMode };
    }
    this.#emit({ type: 'run_settings', run });
    return run;
  }

  /** スレッドの名前が変わったら、動いているセッションの表示名も変える */
  async rename(title: string): Promise<void> {
    if (this.#opts.sessionNamePrefix === undefined) return;
    await this.#agent?.rename?.(`${this.#opts.sessionNamePrefix}${title}`).catch(() => undefined);
  }

  /** 次の送信の前に、変わったモデル・思考の量を動いているセッションに当てる */
  async #applyRun(agent: AgentSession, run: RunSettings): Promise<void> {
    const applied = this.#applied;
    if (!applied) return;
    if (run.model !== applied.model) await agent.setModel?.(run.model);
    if (run.effort !== applied.effort) await agent.setEffort?.(run.effort);
    if (run.permissionMode !== applied.permissionMode) await agent.setPermissionMode?.(run.permissionMode);
    this.#applied = { ...run };
  }

  respondPermission(requestId: string, decision: PermissionDecision): void {
    this.#agent?.respondPermission(requestId, decision);
    // 質問への答えは作者の判断なので、会話の記録に残す（読み直したときと、引き継ぎで使う）
    const turn = this.#liveTurn?.turn;
    if (decision.behavior !== 'allow' || !decision.answers || turn === undefined) return;
    const text = ['質問への回答', ...Object.entries(decision.answers).map(([q, a]) => `・${q}\n  → ${a}`)].join('\n');
    const { threads, threadId } = this.#opts;
    void threads.appendLog(threadId, { ts: new Date().toISOString(), turn, role: 'user', text }).catch(() => undefined);
  }

  /** 動いているセッションに利用上限を問い合わせる（セッションがなければ undefined） */
  async usage(): Promise<RateLimitWindow[] | undefined> {
    return this.#agent?.getUsage ? this.#agent.getUsage() : undefined;
  }

  /** 作者がいまの返答を中断しているところ */
  #stopping: { answer: boolean } | undefined;
  /** 中断のあとのひとことを受け取っているところ */
  #answeringStop = false;

  /** 返答を止める。まだ受け取られていない待ちの発言は取り下げ、その文を返す（入力欄に戻すため） */
  async interrupt(): Promise<string[]> {
    const restored: string[] = [];
    // 見えている返答を止めるときだけ、中断として残す（裏の要約の更新などは別）
    const stopping = this.#liveTurn && !this.#stopping ? (this.#stopping = { answer: !this.#answeringStop }) : undefined;
    for (const id of [...this.#queued.keys()]) {
      const r = await this.cancelQueued(id);
      if (r.cancelled && r.text !== undefined) restored.push(r.text);
    }
    // 取り下げた文は入力欄に戻る。作者は続きを書くところなので、返事はいらない
    if (stopping && restored.length > 0) stopping.answer = false;
    await this.#agent?.interrupt();
    return restored;
  }

  /** 作者の発言を送り、返答が終わるまで待つ。必要なら要約の更新やセッションの入れ替えもする */
  async send(text: string, attachments: readonly Attachment[] = []): Promise<void> {
    if (this.#busy) throw new Error('返答の途中です。終わってから送ってください');
    await this.#work({ text, attachments });
  }

  /** エージェントが自分から始めた続きの返答を受け取り、終わるまで待つ */
  async receiveFollowUp(): Promise<void> {
    if (!this.#busy && this.#followUp) await this.#work();
  }

  async #work(first?: { text: string; attachments: readonly Attachment[] }): Promise<void> {
    this.#busy = true;
    try {
      let next = first;
      while (next || this.#followUp) {
        if (next) await this.#sendOne(next.text, next.attachments);
        else await this.#receiveOne();
        next = this.#takeWaiting();
      }
    } finally {
      this.#busy = false;
      // 終わったのに残っている待ち（エージェントが落ちたなど）は取り下げる
      for (const [id, q] of this.#queued) this.#emit({ type: 'queued_cancelled', id, text: q.text });
      this.#queued.clear();
    }
  }

  /**
   * 返答の途中に送られた発言を待ちに入れる。見えるターンの途中ならすぐエージェントに渡し、
   * 区切りで取り込んでもらう。そうでなければ、いまの作業が終わったら次の発言として送る
   */
  queue(text: string): string {
    const id = randomUUID();
    this.#queued.set(id, { text, sent: false });
    this.#emit({ type: 'queued', id, text });
    if (this.#liveTurn) this.#deliver(this.#liveTurn.agent);
    return id;
  }

  /** 待ちの発言を取り下げる。もう受け取られていたら false */
  async cancelQueued(id: string): Promise<{ cancelled: boolean; text?: string }> {
    const q = this.#queued.get(id);
    if (!q) return { cancelled: false };
    if (q.sent) {
      const agent = this.#liveTurn?.agent ?? this.#agent;
      const ok = (await agent?.cancelQueued?.(id)) ?? false;
      if (!ok || !this.#queued.has(id)) return { cancelled: false };
    }
    this.#queued.delete(id);
    this.#emit({ type: 'queued_cancelled', id, text: q.text });
    // 待ちのために返答の終わりを待っていたなら、もう待たない
    if (![...this.#queued.values()].some((x) => x.sent)) this.#liveTurn?.release();
    return { cancelled: true, text: q.text };
  }

  /**
   * いまの作業を止めて、待ちの発言をすぐに読ませる（待ちが複数あれば全部）。裏の作業は続く。
   * 引き継ぎの更新中など、止めてはいけないときは何もせず false（終わりしだい送られる）
   */
  async sendQueuedNow(): Promise<boolean> {
    const live = this.#liveTurn;
    if (!live) return false;
    this.#deliver(live.agent);
    // 渡した待ちが残っている間は、いまの返答が終わっても続けて受け取る（#runTurn）
    if (![...this.#queued.values()].some((q) => q.sent)) return false;
    await live.agent.interrupt();
    return true;
  }

  /** まだ渡していない待ちの発言を、エージェントに渡す */
  #deliver(agent: AgentSession): void {
    for (const [id, q] of this.#queued) {
      if (q.sent) continue;
      q.sent = true;
      agent.send(q.text, undefined, id);
    }
  }

  /** 作業の終わりに、まだ渡していない待ちの発言をまとめて次の発言にする */
  #takeWaiting(): { text: string; attachments: readonly Attachment[] } | undefined {
    const waiting = [...this.#queued].filter(([, q]) => !q.sent);
    if (waiting.length === 0) return undefined;
    for (const [id, q] of waiting) {
      this.#queued.delete(id);
      this.#emit({ type: 'queued_consumed', id, text: q.text });
    }
    return { text: waiting.map(([, q]) => q.text).join('\n\n'), attachments: [] };
  }

  /** 続きの返答を1つ受け取る。作者の発言はないので、前の往復の続きとして記録する */
  async #receiveOne(): Promise<void> {
    const { threads, threadId } = this.#opts;
    const { turns: turn } = await threads.state(threadId);
    const result = await this.#runTurn(undefined, { visible: true, turn });
    await this.#afterTurn(await this.#answerStop(turn, result, await this.#saveTurn(turn, result)));
  }

  async #sendOne(text: string, attachments: readonly Attachment[]): Promise<void> {
    const { threads, threadId } = this.#opts;
    const state = await threads.state(threadId);
    const turn = state.turns + 1;
    const { images, files } = await this.#placeAttachments(turn, attachments);
    await threads.appendLog(threadId, {
      ts: new Date().toISOString(),
      turn,
      role: 'user',
      text,
      ...(attachments.length ? { attachments: attachments.map((a) => a.name) } : {}),
    });
    const fileNote = files.length
      ? `\n\n添付ファイル（Read で読めます）：\n${files.map((f) => `- ${f.name}：${f.path}`).join('\n')}`
      : '';

    await this.#ensureAgent();
    const notice = await this.#takeNotice();
    const result = await this.#runTurn(withTurnReminder(text + fileNote + notice), { visible: true, turn, images });

    const next = await this.#saveTurn(turn, result);

    if (state.importSessionId) {
      // 取り込みは最初の1回だけ。元の会話を覚えているうちに要約を書いてもらう
      await this.#mutateState((s) => ({ ...s, importSessionId: undefined }));
      if (!result.exited && !result.completed?.isError) {
        // 要約を書いてもらったら、元の会話を抱えたセッションは閉じ、次からは要約で続ける
        const summaryUpdated = await this.#requestSummary(IMPORT_SUMMARY_REQUEST);
        await this.#closeAgent();
        await this.#dropRecord();
        this.#emit({ type: 'session_swapped', reason: 'import', summaryUpdated });
        return;
      }
    }

    await this.#afterTurn(await this.#answerStop(turn, result, next));
  }

  /** 中断のあと、止めたことをひとこと返させる。何も始まっていなかったとき・すぐ次の発言が来たときは返させない */
  async #answerStop(turn: number, result: TurnResult, state: ThreadState): Promise<ThreadState> {
    const agent = this.#agent;
    if (!result.stopped?.answer || !result.started || !agent) return state;
    await new Promise((r) => setTimeout(r, this.#settings.stopGraceMs));
    // 待っている間に、次の発言・裏の作業の続き・終了があれば、そちらを優先する
    if (this.#agent !== agent || this.#queued.size > 0 || this.#followUp) return state;
    this.#answeringStop = true;
    try {
      return await this.#saveTurn(turn, await this.#runTurn(STOP_REQUEST, { visible: true, turn }));
    } finally {
      this.#answeringStop = false;
    }
  }

  /** 返答をログに残し、使用量などを保存する */
  async #saveTurn(turn: number, result: TurnResult): Promise<ThreadState> {
    const { threads, threadId } = this.#opts;
    if (result.assistantText) {
      await threads.appendLog(threadId, {
        ts: new Date().toISOString(),
        turn,
        role: 'assistant',
        text: result.assistantText,
      });
    }
    if (result.stopped) await this.#logStop(turn);
    // 返答中にモードなどが変わっていることがあるので、読み直してから書く
    const next = await this.#mutateState((latest) => ({
      ...latest,
      turns: turn,
      lastContext: result.completed?.contextUsage ?? latest.lastContext,
      ...(result.summaryWritten ? { summaryTurn: turn } : {}),
    }));
    if (result.summaryWritten) this.#emit({ type: 'summary_updated' });
    await this.#saveRecord(next);
    return next;
  }

  #logStop(turn: number): Promise<void> {
    return this.#opts.threads.appendLog(this.#opts.threadId, { ts: new Date().toISOString(), turn, role: 'notice', text: INTERRUPTED_TEXT });
  }

  /** ターンのあとの判断：使用量が多ければ入れ替え、要約が古ければ更新を頼む */
  async #afterTurn(state: ThreadState): Promise<void> {
    if (!this.#agent) return;
    // 続きの返答が待っている・裏の作業が動いているうちは待つ（入れ替えると作業が止まり、要約の依頼は続きの返答と混ざる）
    if (this.#followUp) return;
    const ratio = state.lastContext?.ratio ?? 0;
    if (this.#background?.some((t) => t.kind === 'agent')) {
      if (ratio < SUBAGENT_WAIT_LIMIT) return;
    } else if (this.#background?.length) {
      this.#deferredFrom ??= state.turns;
      if (state.turns - this.#deferredFrom < BACKGROUND_GRACE_TURNS) return;
    }
    this.#deferredFrom = undefined;
    const used = state.lastContext?.used ?? 0;
    if (ratio >= this.#settings.swapThreshold || used >= this.#settings.swapTokens) {
      await this.#swap('context');
    } else if (state.turns - state.summaryTurn >= this.#settings.summaryEveryTurns) {
      await this.#requestSummary(SUMMARY_REQUEST);
    }
  }

  /** セッションを入れ替える（タスクの区切りなど、外からも呼べる） */
  async swap(reason: SwapReason): Promise<void> {
    if (this.#busy) throw new Error('返答の途中は入れ替えられません');
    this.#busy = true;
    try {
      await this.#swap(reason);
    } finally {
      this.#busy = false;
    }
  }

  async #swap(reason: SwapReason): Promise<void> {
    const summaryUpdated = this.#agent ? await this.#requestSummary(SWAP_REQUEST + stoppingNote(this.#background ?? [])) : false;
    // 要約を書いている間に終わったものは含めない
    const stopped = (this.#background ?? []).map((t) => t.description);
    await this.#closeAgent();
    await this.#dropRecord();
    this.#emit({ type: 'session_swapped', reason, summaryUpdated, ...(stopped.length > 0 ? { stopped } : {}) });
  }

  /** 裏のターンで要約の更新を頼む。更新されたら true */
  async #requestSummary(prompt: string): Promise<boolean> {
    const result = await this.#runTurn(prompt, { visible: false });
    if (!result.summaryWritten) return false;
    await this.#mutateState((state) => ({ ...state, summaryTurn: state.turns }));
    this.#emit({ type: 'summary_updated' });
    return true;
  }

  /** スレッドを閉じる。summarize なら最後に要約を更新させる */
  async close(options: { summarize?: boolean } = {}): Promise<void> {
    if (this.#agent && options.summarize) {
      const state = await this.#opts.threads.state(this.#opts.threadId);
      if (state.turns > state.summaryTurn) await this.#requestSummary(SWAP_REQUEST);
    }
    await this.#closeAgent();
  }

  async #closeAgent(): Promise<void> {
    const agent = this.#agent;
    this.#agent = undefined;
    this.#applied = undefined;
    this.#forgetBackground();
    if (agent) await agent.close();
  }

  /** セッションが終わった：裏の作業も一緒に止まる */
  #forgetBackground(): void {
    if (this.#background?.length) this.#emit({ type: 'background_tasks', tasks: [] });
    this.#background = undefined;
    this.#followUp = undefined;
    this.#deferredFrom = undefined;
  }

  /** ターンの外でも届く、裏の作業の知らせと、そのあとに自分から始まる返答を受ける */
  #watchBackground(e: AgentEvent): void {
    if (e.type === 'background_tasks') {
      this.#background = e.tasks;
      this.#emit(e);
      return;
    }
    if (e.type === 'subagent') return this.#emit(e);
    if (this.#turnActive) return;
    if (e.type === 'exited') {
      this.#forgetBackground();
    } else if (this.#followUp) {
      this.#followUp.push(e);
    } else if (e.type === 'session_started' && this.#background !== undefined) {
      this.#followUp = [e];
      this.#opts.onFollowUp?.();
    }
  }

  get #recordFile(): string {
    return path.join(this.#opts.runtimeDir, this.#opts.threadId, 'session.json');
  }

  /** 動いているセッションを控える（アプリを閉じても、続きから開けるように） */
  async #saveRecord(state: ThreadState): Promise<void> {
    if (!this.#agent || !this.#sessionId) return this.#dropRecord();
    const record: SessionRecord = {
      sessionId: this.#sessionId,
      agent: state.agent,
      cwd: this.#opts.cwd,
      turns: state.turns,
      used: state.lastContext?.used ?? 0,
      at: new Date().toISOString(),
      rules: this.#givenRules,
    };
    await writeFile(this.#recordFile, JSON.stringify(record), 'utf8').catch(() => undefined);
  }

  /** 控えを捨てる（要約で入れ替えたあと・落ちたあとは、新しいセッションから始める） */
  async #dropRecord(): Promise<void> {
    await rm(this.#recordFile, { force: true }).catch(() => undefined);
  }

  /** 続きから開けるセッションの控え（なければ undefined） */
  async #reopenable(state: ThreadState, packetFile: string): Promise<SessionRecord | undefined> {
    const { sessionExists, cwd } = this.#opts;
    if (!sessionExists || state.importSessionId || !existsSync(packetFile)) return undefined;
    try {
      const record = JSON.parse(await readFile(this.#recordFile, 'utf8')) as SessionRecord;
      const ok =
        typeof record.sessionId === 'string' &&
        canReopen(record, { agent: state.agent, cwd, turns: state.turns, time: Date.now() }) &&
        sessionExists(record.sessionId, cwd);
      return ok ? record : undefined;
    } catch {
      return undefined;
    }
  }

  /** 次の発言に添える知らせ：続きから開いたこと、決まりが変わったこと（動いているセッションは古い決まりしか知らないため） */
  async #takeNotice(): Promise<string> {
    const notes: string[] = [];
    if (this.#notice) notes.push(this.#notice);
    this.#notice = undefined;
    const rules = rulesSection((await this.#opts.rules?.()) ?? {});
    if (rules !== this.#givenRules) {
      this.#givenRules = rules;
      notes.push(`（Iolite より：作者が決まりを変えました。これからは次に従ってください）\n\n${rules || '（決まりはなくなりました）'}`);
    }
    return notes.map((n) => `\n\n${n}`).join('');
  }

  /** セッションがなければ、再開パケットを組み立てて起動する */
  async #ensureAgent(): Promise<AgentSession> {
    if (this.#agent) return this.#agent;
    const { threads, threadId, runtimeDir, projectRoot, mcpServer, cwd } = this.#opts;

    const [meta, state, summary, projectNotes, log, git, rules] = await Promise.all([
      threads.meta(threadId),
      threads.state(threadId),
      threads.summary(threadId),
      threads.projectNotes(),
      threads.readLog(threadId),
      takeGitSnapshot(cwd),
      this.#opts.rules?.() ?? Promise.resolve({}),
    ]);
    if (!meta) throw new Error(`スレッド ${threadId} が見つかりません`);

    const count = recentTurnCount(state.turns, state.summaryTurn, this.#settings.recentTurns);
    // 今まさに送ろうとしている発言は、すでにログにあっても入れない（終わった往復だけ）
    const finished = log.filter((e) => e.turn <= state.turns);
    const packet = buildResumePacket({
      thread: meta,
      turns: state.turns,
      summaryTurn: state.summaryTurn,
      summary,
      rules,
      projectNotes,
      recentLog: lastTurns(finished, count),
      git,
    });

    const dir = path.join(runtimeDir, threadId);
    await mkdir(dir, { recursive: true });
    const packetFile = path.join(dir, 'resume-packet.md');
    const mcpFile = path.join(dir, 'mcp.json');
    // 途中のやることリストがあれば、引き継ぎに入れる（終わっていれば入れない）
    const plan = await threads.plan(threadId);
    const planText =
      plan && plan.items.some((i) => i.status !== 'completed')
        ? `\n\n## やることリスト（update_plan。続きから進める）\n\n${formatPlan(plan)}`
        : '';
    const familyText = (await familySection(threads, meta)) + cwdSection(cwd) + VISUAL_SECTION + (this.#opts.extraSection ?? '');
    const sessionName = this.#opts.sessionNamePrefix !== undefined ? `${this.#opts.sessionNamePrefix}${meta.title}` : undefined;
    // 自分がセッションの一覧のどれかを分かるように、名前を書いておく
    const named = sessionName
      ? `${packet}${planText}${familyText}\n\n## このセッションの名前\n\nセッションの一覧（ListAgents など）では「${sessionName}」という名前で出ます。` +
        'ほかの Iolite のスレッドも「Iolite：プロジェクト／スレッド名」の形で出ます。' +
        'Iolite はセッションを要約で引き継ぎながら入れ替えるので、同じスレッドの古いセッションや、デスクトップアプリの元のセッションが一覧に残っていることがあります。' +
        '\n\nIolite のほかのスレッドとやりとりするときは、SendMessage ではなく iolite の道具を使ってください' +
        '（list_threads で探す、read_thread で読む、ask_thread で質問する）。相手のセッションが閉じていても届きます。' +
        'やりとりは両方のトークンを使うので、必要なことはしっかり伝えつつ節約してください：' +
        '読めば分かることは read_thread で済ませる、聞くときは要点を1回にまとめる、往復は最小限にする。'
      : `${packet}${planText}${familyText}`;
    // 閉じたばかりのセッションがあれば続きから開く。渡すものを前と同じにしておくと、前のやりとりを安く読める
    const reopened = await this.#reopenable(state, packetFile);
    if (!reopened) await writeFile(packetFile, named, 'utf8');
    this.#givenRules = reopened ? reopened.rules : rulesSection(rules);
    this.#notice = reopened ? REOPENED_NOTE : undefined;
    this.#sessionId = undefined;
    await writeFile(
      mcpFile,
      JSON.stringify({
        mcpServers: {
          iolite: {
            type: 'stdio',
            command: mcpServer.command,
            args: mcpServer.args,
            env: {
              ...mcpServer.env,
              IOLITE_THREAD_DIR: threads.threadDir(threadId),
              IOLITE_THREAD_ID: threadId,
              IOLITE_PROJECT_ROOT: projectRoot,
              IOLITE_SUMMARY_LIMIT: String(this.#settings.summaryLimit),
            },
          },
        },
      }),
      'utf8',
    );

    const run = state.run ?? { ...DEFAULT_RUN_SETTINGS };
    await mkdir(this.attachmentsDir, { recursive: true });
    // 取り込んだスレッドの最初のセッションは、元の Claude のセッションを写しとして続きから開く
    const importing = state.importSessionId && state.turns === 0 ? state.importSessionId : undefined;
    const agent = this.#opts.createAgent({
      agent: state.agent,
      ...(importing ? { resumeSessionId: importing, forkSession: true } : reopened ? { resumeSessionId: reopened.sessionId } : {}),
      ...(sessionName ? { sessionName } : {}),
      addDirs: [this.attachmentsDir],
      cwd,
      appendSystemPromptFile: packetFile,
      mcpConfigPath: mcpFile,
      allowedTools: [
        IOLITE_TOOLS.writeHandover,
        IOLITE_TOOLS.readThreadLog,
        IOLITE_TOOLS.readProjectNotes,
        IOLITE_TOOLS.proposeRule,
        IOLITE_TOOLS.updatePlan,
        IOLITE_TOOLS.showVisual,
        IOLITE_TOOLS.listThreads,
        IOLITE_TOOLS.readThread,
        IOLITE_TOOLS.askThread,
        ...(this.#opts.extraAllowedTools ?? []),
      ],
      run,
    });
    this.#agent = agent;
    this.#applied = { ...run };
    // CLI 側でモードが変わったとき（計画の承認など）も、スレッドの設定に残す
    agent.on((e) => {
      if (this.#agent === agent) this.#watchBackground(e);
      if (e.type === 'session_started' && this.#agent === agent && e.sessionId) this.#sessionId = e.sessionId;
      if (e.type !== 'mode_changed' || this.#agent !== agent || !this.#applied) return;
      if (e.mode === this.#applied.permissionMode) return;
      this.#applied = { ...this.#applied, permissionMode: e.mode };
      void this.#mutateState((s) => ({ ...s, run: { ...s.run!, permissionMode: e.mode } })).then((s) =>
        this.#emit({ type: 'run_settings', run: s.run! }),
      );
    });
    return agent;
  }

  /**
   * 1ターン動かす。visible でないターン（裏の要約依頼）は作者に見せず、ログにも残さない。
   * text がなければ何も送らず、エージェントが自分から始めた返答を、取り置いた分から受け取る
   */
  async #runTurn(
    text: string | undefined,
    opts: { visible: boolean; turn?: number; images?: readonly ImageInput[] },
  ): Promise<TurnResult> {
    const agent = await this.#ensureAgent();
    const { threads, threadId } = this.#opts;
    if (opts.visible && text !== undefined) await this.#applyRun(agent, (await threads.state(threadId)).run ?? { ...DEFAULT_RUN_SETTINGS });
    const handoverCalls = new Set<string>();
    const planCalls = new Set<string>();
    let agentPlan = false;
    const assistantTexts: string[] = [];
    const pendingLogs: Promise<void>[] = [];
    const result: TurnResult = { assistantText: '', summaryWritten: false, exited: false, started: false };
    if (opts.visible) this.#stopping = undefined;

    await new Promise<void>((resolve) => {
      const onEvent = (e: AgentEvent) => {
        // 裏の作業の一覧とサブエージェントの様子は、ターンの外でも届くので #watchBackground が知らせる
        if (e.type === 'background_tasks' || e.type === 'subagent') return;
        if (e.type === 'tool_call' && e.name === IOLITE_TOOLS.writeHandover) handoverCalls.add(e.toolUseId);
        if (e.type === 'tool_result' && handoverCalls.has(e.toolUseId) && !e.isError) result.summaryWritten = true;
        if (e.type === 'tool_call' && e.name === IOLITE_TOOLS.updatePlan && !agentPlan) planCalls.add(e.toolUseId);
        // エージェント自身のやることリスト（agy など）は、セーブデータに書いてから知らせる
        if (e.type === 'agent_plan' && opts.visible) {
          // このターンは保存したものを知らせるので、道具の結果から読み直さない（古いものと前後しないように）
          planCalls.clear();
          agentPlan = true;
          const plan = { items: e.items, updatedAt: new Date().toISOString() };
          pendingLogs.push(threads.savePlan(threadId, plan).then(() => this.#emit({ type: 'plan_updated', plan })));
          return;
        }
        // やることリストが更新されたら、保存されたものを読んで知らせる
        if (e.type === 'tool_result' && planCalls.has(e.toolUseId) && !e.isError && opts.visible) {
          void threads.plan(threadId).then((plan) => plan && this.#emit({ type: 'plan_updated', plan }));
        }
        if (e.type === 'assistant_text' || e.type === 'text_delta' || e.type === 'tool_call') result.started = true;
        // 止めたことを伝えるだけのはずが、作業を始めようとしたら止める
        if (e.type === 'tool_call' && this.#answeringStop) void agent.interrupt();
        if (e.type === 'assistant_text') assistantTexts.push(e.text);
        if (e.type === 'user_replayed') {
          const q = this.#queued.get(e.uuid);
          if (q) {
            this.#queued.delete(e.uuid);
            if (opts.turn !== undefined) {
              pendingLogs.push(
                threads.appendLog(threadId, { ts: new Date().toISOString(), turn: opts.turn, role: 'user', text: q.text }),
              );
            }
            this.#emit({ type: 'queued_consumed', id: e.uuid, text: q.text });
          }
          return;
        }

        if (opts.visible) {
          if (e.type === 'tool_call' && opts.turn !== undefined) {
            pendingLogs.push(
              threads.appendLog(threadId, {
                ts: new Date().toISOString(),
                turn: opts.turn,
                role: 'tool',
                name: e.name,
                // 図は、開き直しても見られるように全体を残す（引き継ぎや読み返しに入るのは先頭だけ）
                input: clip(JSON.stringify(e.input) ?? '', e.name === IOLITE_TOOLS.showVisual ? VISUAL_LOG_LIMIT : 300),
              } satisfies LogEntry),
            );
          }
          if (e.type === 'turn_completed' && (this.#stopping || (this.#answeringStop && !e.resultText))) {
            // 中断による終わりは、失敗として見せない
            this.#emit({ ...e, isError: false, resultText: '' });
            if (this.#stopping) this.#emit({ type: 'interrupted' });
          } else this.#emit(e);
        } else if (e.type === 'permission_request') {
          // 裏のターンでは iolite の道具しか使わせない（それらは事前に許可済み）
          agent.respondPermission(e.requestId, {
            behavior: 'deny',
            message: '要約の更新中は、write_handover 以外の道具は使えません',
          });
        }

        if (e.type === 'turn_completed') {
          result.completed = e;
          const stopped = opts.visible ? this.#stopping : undefined;
          if (opts.visible) this.#stopping = undefined;
          // 渡した待ちの発言がまだ受け取られていなければ、続けてそれへの返答がある
          if (opts.visible && [...this.#queued.values()].some((q) => q.sent)) {
            if (stopped && opts.turn !== undefined) pendingLogs.push(this.#logStop(opts.turn));
            return;
          }
          if (stopped) result.stopped = stopped;
          finish();
        } else if (e.type === 'exited') {
          result.exited = true;
          finish();
        }
      };
      let finished = false;
      const off = agent.on(onEvent);
      this.#turnActive = true;
      const finish = () => {
        finished = true;
        off();
        this.#turnActive = false;
        if (opts.visible) this.#liveTurn = undefined;
        resolve();
      };
      if (text !== undefined) agent.send(text, opts.images);
      if (opts.visible) {
        this.#liveTurn = { agent, turn: opts.turn, release: () => result.completed && finish() };
        this.#deliver(agent);
        // 取り置いた分を先に流す。その中で返答が終わったら、残りは次の返答として取り置く
        const waiting = this.#followUp ?? [];
        this.#followUp = undefined;
        while (waiting.length > 0 && !finished) onEvent(waiting.shift()!);
        const rest = waiting.findIndex((e) => e.type === 'session_started');
        if (finished && rest >= 0) this.#followUp = waiting.slice(rest);
      }
    });

    await Promise.all(pendingLogs);
    // 落ちたセッションは捨てる（次の発言で再開パケットから起動し直す）
    if (result.exited) {
      this.#agent = undefined;
      this.#applied = undefined;
      this.#forgetBackground();
      await this.#dropRecord();
    }
    result.assistantText = assistantTexts.join('\n\n');
    return result;
  }
}

/** 図の記録の上限（道具の上限 80,000 字に、JSON にしたときに増える分を足したもの） */
const VISUAL_LOG_LIMIT = 200_000;

/** 引き継ぎに書く、図の見せ方 */
const VISUAL_SECTION =
  '\n\n## 図やデザイン案の見せ方\n\nデザインの案出しや、文章より見たほうが早いもの（画面の配置・仕組みの図・グラフなど）は、' +
  'iolite の道具 show_visual で会話の中に見せられます。デザインを何案か頼まれたら、文章だけで済ませず、これで見比べられるようにしてください。';

/** 引き継ぎに書く、コマンドの動く場所。書かないと、毎回コマンドの頭に作業フォルダへの cd を付けがち */
export function cwdSection(cwd: string): string {
  return (
    `\n\n## コマンドの動く場所\n\nコマンドは最初から作業フォルダ（${cwd}）で動きます。コマンドの頭に、このフォルダへの cd を付けないでください。` +
    'ほかのフォルダを扱うときは、cd で移らず、絶対パスか `git -C` などのオプションで指定してください。'
  );
}

/**
 * 引き継ぎに書く、スレッドの親子と、変更の伝え方。親子がなければ空
 */
export async function familySection(threads: ThreadStore, meta: ThreadMeta): Promise<string> {
  const parent = meta.parentId ? await threads.meta(meta.parentId) : undefined;
  const children = (await threads.list()).filter((m) => m.parentId === meta.id && m.status !== 'closed');
  if (!parent && children.length === 0) return '';
  const lines = ['', '', '## スレッドの親子', ''];
  if (parent) lines.push(`- 親：「${parent.title}」（${parent.id}）。全体を見ているスレッド`);
  for (const c of children) lines.push(`- 子：「${c.title}」（${c.id}）。全体の一部を受け持つスレッド`);
  lines.push(
    '',
    '親子のあいだでは、仕様や方針の変更を伝え合って足並みをそろえます（道具は iolite の read_thread・ask_thread）。',
    '- 伝えるときは、必要なこと（何が変わったか・理由・相手に影響しそうな点）を省かず、1通にまとめる。トークンを節約するため、前置きや繰り返しは書かず、往復は最小限にする',
    '- 作者に「全体にも伝えて」「子にも伝えて」「親に伝えて」と言われたら、相手それぞれに変更の内容と理由を伝え、受け取ったことと、相手の作業への影響を返してもらう。結果を作者に報告する',
  );
  if (children.length) {
    lines.push('- 全体の仕様や方針が変わり、子にも関わると自分で判断したときは、伝えてよい。ただし、いきなり伝えずに、まず read_thread で子の状況を確かめ、ask_thread で変更が子の作業とぶつからないかを確認し合ってから伝える');
  }
  if (parent) {
    lines.push('- 自分の作業が全体の仕様に関わると判断したときは、同じ手順（状況を確かめ、確認し合ってから）で親に報告する');
  }
  lines.push('- 相手が返答中で届かなければ、終わってから伝え直すか、作者に知らせる');
  return lines.join('\n');
}
