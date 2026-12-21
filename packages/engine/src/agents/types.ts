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

export type AgentEvent =
  /** セッションが始まった（または再開した）。Claude Code では毎ターンの最初にも届く */
  | { type: 'session_started'; sessionId: string; model: string; cwd: string }
  /** モデルへのリクエストを始めた */
  | { type: 'requesting' }
  /** 返答の文字が少しずつ届いた（ストリーミング表示用） */
  | { type: 'text_delta'; text: string }
  /** 返答の1ブロックがそろった */
  | { type: 'assistant_text'; text: string }
  /** 考え中（中身は届かないことが多いので、状態だけを伝える） */
  | { type: 'thinking' }
  /** ツールを呼び出した */
  | { type: 'tool_call'; toolUseId: string; name: string; input: unknown }
  /** ツールの結果が返った */
  | { type: 'tool_result'; toolUseId: string; content: string; isError: boolean }
  /** ツールの実行に作者の許可が必要 */
  | {
      type: 'permission_request';
      requestId: string;
      toolName: string;
      toolUseId?: string;
      input: unknown;
      description?: string;
    }
  /** 1回のやりとり（作者の発言 → エージェントの返答）が終わった */
  | {
      type: 'turn_completed';
      isError: boolean;
      resultText: string;
      contextUsage?: ContextUsage;
      costUsd?: number;
    }
  /** 利用上限の状況が更新された */
  | { type: 'rate_limit'; windows: RateLimitWindow[] }
  /** エージェントのプロセスがエラー出力に書いた */
  | { type: 'stderr'; text: string }
  /** エージェントのプロセスが終わった */
  | { type: 'exited'; code: number | null };

export type PermissionDecision = { behavior: 'allow' } | { behavior: 'deny'; message: string };

export type AgentEventListener = (event: AgentEvent) => void;

/** 動いているエージェントのセッション1つ */
export interface AgentSession {
  /** イベントを受け取る。戻り値の関数で受け取りをやめる */
  on(listener: AgentEventListener): () => void;
  /** 作者の発言を送る */
  send(text: string): void;
  /** 許可の確認に答える */
  respondPermission(requestId: string, decision: PermissionDecision): void;
  /** 今の返答を止める */
  interrupt(): Promise<void>;
  /** セッションを終える。プロセスの終了コードを返す */
  close(): Promise<number | null>;
}
