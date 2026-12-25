/**
 * エージェントの種類（Claude Code、将来の Antigravity など）によらない共通の型。
 * 画面やスレッド管理はこの型だけを見て動き、各エージェントの細かい形式は知らない。
 */

/** コンテキストの使用量。セッションの自動入れ替え（既定 40%）の判断に使う */
export interface ContextUsage {
  /** 今コンテキストに入っているトークン数 */
  used: number;
  /** コンテキストの大きさ（トークン数） */
  size: number;
  /** used / size（0〜1） */
  ratio: number;
}

/** 利用上限の状況（5時間枠・7日枠など） */
export interface RateLimitWindow {
  name: string;
  /** 使用率（0〜1） */
  utilization: number;
  /** リセットされる時刻（UNIX 秒） */
  resetsAt?: number;
}

/** 権限のモード（CLI の --permission-mode と同じ値） */
export type PermissionMode = 'default' | 'acceptEdits' | 'plan' | 'auto' | 'bypassPermissions';
export const PERMISSION_MODES: readonly PermissionMode[] = ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'];

/** 思考の量 */
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

/** スレッドごとの実行の設定 */
/** スレッドを担当するエージェント（Claude Code の CLI か、Antigravity の CLI（agy）） */
export type AgentKind = 'claude-code' | 'antigravity';
export const AGENT_KINDS: readonly AgentKind[] = ['claude-code', 'antigravity'];
export const isAgentKind = (v: unknown): v is AgentKind => v === 'claude-code' || v === 'antigravity';

export interface RunSettings {
  permissionMode: PermissionMode;
  model?: string;
  effort?: Effort;
}

/** 既定のモデル（「既定」では何が動くか分からないので、はっきり指定する） */
export const DEFAULT_MODEL = 'opus';

/** 既定の思考の量（CLI の既定と同じ。こちらもはっきり指定する） */
export const DEFAULT_EFFORT: Effort = 'medium';

/** 新しいスレッドの既定：オート・Opus・中 */
export const DEFAULT_RUN_SETTINGS: RunSettings = { permissionMode: 'auto', model: DEFAULT_MODEL, effort: DEFAULT_EFFORT };

/** 外から来た値を RunSettings として確かめる（知らない値は既定に戻す） */
export function normalizeRunSettings(value: unknown): RunSettings {
  const v = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  const mode = PERMISSION_MODES.find((m) => m === v['permissionMode']) ?? DEFAULT_RUN_SETTINGS.permissionMode;
  const model =
    typeof v['model'] === 'string' && v['model'] !== 'default' && /^[\w.[\]-]{1,80}$/.test(v['model'])
      ? v['model']
      : DEFAULT_MODEL;
  const effort = EFFORTS.find((e) => e === v['effort']) ?? DEFAULT_EFFORT;
  return { permissionMode: mode, model, effort };
}

/** 添付する画像（base64） */
export interface ImageInput {
  mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
  data: string;
}

/** 作者が添付したもの。path はこの端末の一時的な場所（画面側で用意したもの） */
export interface Attachment {
  kind: 'image' | 'file';
  /** 表示名（元のファイル名） */
  name: string;
  path: string;
  /** 画像の形式（kind が image のとき） */
  mediaType?: ImageInput['mediaType'];
}

/** 道具の結果の画像（base64） */
export interface ToolImage {
  mediaType: string;
  data: string;
}

/** 1つの結果から画面に渡す画像の数（多すぎると重くなるので） */
export const MAX_TOOL_IMAGES = 4;

/** 裏で動いている作業（バックグラウンドのコマンド・サブエージェントなど） */
export interface BackgroundTask {
  id: string;
  description: string;
  /** サブエージェントに任せたもの（なければコマンドなど） */
  kind?: 'agent';
  /** 始めた時刻（ミリ秒） */
  startedAt?: number;
}

/** サブエージェントの中で起きたこと（右のパネルに出すだけで、会話の記録やセーブデータには入れない） */
export type SubagentUpdate =
  /** taskId：裏の作業の一覧（BackgroundTask）の ID */
  | { kind: 'started'; taskId: string; title: string; prompt?: string; agentType?: string }
  | { kind: 'progress'; step?: string; tools?: number; tokens?: number }
  | { kind: 'thinking' }
  | { kind: 'text'; text: string }
  | { kind: 'tool_call'; toolUseId: string; name: string; input: unknown }
  | { kind: 'tool_result'; toolUseId: string; content: string; isError: boolean; images?: ToolImage[] }
  | { kind: 'finished'; status: 'completed' | 'failed' | 'stopped' };

export type AgentEvent =
  /** uuid を付けて送った発言を、エージェントが受け取った（返答の途中なら、その返答に取り込まれた） */
  | { type: 'user_replayed'; uuid: string }
  /** セッションが始まった（または再開した）。Claude Code では毎ターンの最初にも届く */
  | { type: 'session_started'; sessionId: string; model: string; cwd: string }
  /** 権限のモードが変わった（計画の承認などで CLI 側から変わることもある） */
  | { type: 'mode_changed'; mode: PermissionMode }
  /** モデルへのリクエストを始めた */
  | { type: 'requesting' }
  /** 返答の文字が少しずつ届いた（ストリーミング表示用） */
  | { type: 'text_delta'; text: string }
  /** 返答の1ブロックがそろった */
  | { type: 'assistant_text'; text: string }
  /** 考え始めた */
  | { type: 'thinking' }
  /** 思考の要約が少しずつ届いた（思考の表示を「要約」にしているとき） */
  | { type: 'thinking_delta'; text: string }
  /** 思考に使ったトークンの見積もり（考えている間に増えていく） */
  | { type: 'thinking_tokens'; tokens: number }
  /** ツールの入力（書き込む内容・コマンドなど）を組み立て始めた。そろうと tool_call が届く */
  | { type: 'tool_preparing'; name: string }
  /** ツールを呼び出した */
  | { type: 'tool_call'; toolUseId: string; name: string; input: unknown }
  /** ツールの結果が返った */
  | {
      type: 'tool_result';
      toolUseId: string;
      content: string;
      isError: boolean;
      /** 結果に含まれた画像（スクリーンショットなど。画面に出すだけで、ログやセーブデータには入れない） */
      images?: ToolImage[];
    }
  /** ツールの実行に作者の許可が必要 */
  | {
      type: 'permission_request';
      requestId: string;
      toolName: string;
      toolUseId?: string;
      input: unknown;
      description?: string;
    }
  /** 許可の確認が取り消された（返答を途中で止めたときなど。もう答えられない） */
  | { type: 'permission_cancelled'; requestId: string }
  /** 1回のやりとり（作者の発言 → エージェントの返答）が終わった */
  | {
      type: 'turn_completed';
      isError: boolean;
      resultText: string;
      contextUsage?: ContextUsage;
      costUsd?: number;
    }
  /** エージェント自身のやることリストが変わった（agy の update_steps など。Iolite のやることリストとして扱う） */
  | { type: 'agent_plan'; items: { content: string; status: 'pending' | 'in_progress' | 'completed' }[] }
  /**
   * 裏で動いている作業の一覧が変わった（いま動いているものの全部）。
   * 返答が終わったあとも動き続け、終わるとエージェントが自分から続きの返答を始める（session_started から届く）
   */
  | { type: 'background_tasks'; tasks: BackgroundTask[] }
  /** サブエージェントの中の様子。id はサブエージェントを始めた操作（Agent）の ID。返答が終わったあとも届く */
  | { type: 'subagent'; id: string; update: SubagentUpdate }
  /** 利用上限の状況が更新された */
  | { type: 'rate_limit'; windows: RateLimitWindow[] }
  /** エージェントのプロセスがエラー出力に書いた */
  | { type: 'stderr'; text: string }
  /** エージェントのプロセスが終わった */
  | { type: 'exited'; code: number | null };

export type PermissionDecision =
  /** mode を付けると、許可と同時に権限のモードを切り替える（計画の承認） */
  | {
      behavior: 'allow';
      mode?: PermissionMode;
      /** エージェントからの質問（AskUserQuestion）への答え。質問の文 → 答え */
      answers?: Record<string, string>;
    }
  | { behavior: 'deny'; message: string };

export type AgentEventListener = (event: AgentEvent) => void;

/** 動いているエージェントのセッション1つ */
export interface AgentSession {
  /** イベントを受け取る。戻り値の関数で受け取りをやめる */
  on(listener: AgentEventListener): () => void;
  /** 作者の発言を送る（画像を添えられる） */
  /** uuid を付けると、受け取ったときに user_replayed で知らせる（返答の途中に送ったものの追跡用） */
  send(text: string, images?: readonly ImageInput[], uuid?: string): void;
  /** 返答の途中に送って、まだ受け取られていない発言を取り下げる（取り下げられたら true） */
  cancelQueued?(uuid: string): Promise<boolean>;
  /** 利用上限（5時間・7日の枠）を問い合わせる。メッセージは送らない */
  getUsage?(): Promise<RateLimitWindow[]>;
  /** 許可の確認に答える */
  respondPermission(requestId: string, decision: PermissionDecision): void;
  /** 権限のモードをその場で切り替える */
  setPermissionMode?(mode: PermissionMode): Promise<void>;
  /** モデルを切り替える（undefined で既定） */
  setModel?(model: string | undefined): Promise<void>;
  /** 思考の量を切り替える（undefined で既定） */
  setEffort?(effort: Effort | undefined): Promise<void>;
  /** セッションの表示名を変える（セッションの一覧に出る名前） */
  rename?(name: string): Promise<void>;
  /** 今の返答を止める */
  interrupt(): Promise<void>;
  /** セッションを終える。プロセスの終了コードを返す */
  close(): Promise<number | null>;
}

/** agy の既定のモデルと思考の量 */
export const AGY_DEFAULT_MODEL = 'gemini-4-neon';

/** Claude Code のモデルの呼び名（agy のスレッドに残っていたら使わない） */
const CLAUDE_MODEL_ALIASES = new Set(['opus', 'sonnet', 'haiku', 'fable', 'default']);

/**
 * エージェントに合わないモデルを、そのエージェントの既定に直す。
 * Claude Code では、呼び名（opus など。常に最新）も、版を指定した名前（claude-opus-5-5 など）もそのまま使う。
 * 新しい呼び名が増えても使えるよう、知っている名前だけに絞らず、Gemini のものだけを外す
 */
export function runFor(agent: AgentKind, run: RunSettings): RunSettings {
  if (agent === 'antigravity') {
    const model = run.model && !CLAUDE_MODEL_ALIASES.has(run.model) ? run.model : AGY_DEFAULT_MODEL;
    return { ...run, model };
  }
  return { ...run, model: run.model && !run.model.startsWith('gemini') ? run.model : DEFAULT_MODEL };
}

/** エージェントを切り替えるとき：モデルの名前は相手に通じるとは限らないので、相手の既定から始める */
export function runForSwitch(agent: AgentKind, run: RunSettings): RunSettings {
  return { ...run, model: agent === 'antigravity' ? AGY_DEFAULT_MODEL : DEFAULT_MODEL };
}
