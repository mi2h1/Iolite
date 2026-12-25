import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, openSync } from 'node:fs';
import { devNull } from 'node:os';
import { createInterface } from 'node:readline';
import type {
  RateLimitWindow,
  AgentEvent,
  AgentEventListener,
  AgentSession,
  Effort,
  ImageInput,
  PermissionDecision,
  PermissionMode,
} from '../types.ts';
import {
  controlRequest,
  type Json,
  parseLine,
  permissionResponse,
  readPermissionRequest,
  translate,
  type TranslateState,
  unsupportedResponse,
  userMessage,
} from './protocol.ts';
import { resolveClaudeBinary } from './resolve-binary.ts';
import { parseUsageWindows } from './usage.ts';

export interface ClaudeCodeSessionOptions {
  /** 作業フォルダ */
  cwd: string;
  /** モデル（'sonnet'、'haiku' などの別名、または正式名） */
  model?: string;
  permissionMode?: PermissionMode;
  /** 思考の量 */
  effort?: Effort;
  /** セッションの表示名（セッションの一覧に出る名前） */
  name?: string;
  /** 続きから再開するセッション ID */
  resumeSessionId?: string;
  /** 再開するとき、元のセッションは変えずに写しとして開く */
  forkSession?: boolean;
  /** システムプロンプトの末尾に足す文 */
  appendSystemPrompt?: string;
  /** システムプロンプトの末尾に足す文を書いたファイル（再開パケットなど長いもの） */
  appendSystemPromptFile?: string;
  /** 追加で読み込む MCP サーバーの設定ファイル（JSON） */
  mcpConfigPath?: string;
  /** 作業フォルダのほかに読み書きしてよいフォルダ（添付の置き場など） */
  addDirs?: readonly string[];
  /** 確認なしで使ってよい道具（例：mcp__iolite__write_handover） */
  allowedTools?: readonly string[];
  /** 実行ファイルの場所。省略時は PATH から探す */
  binaryPath?: string;
}

/** CLI に渡す引数を組み立てる */
export function buildClaudeArgs(options: ClaudeCodeSessionOptions): string[] {
  const args = [
    '-p',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    // 受け取った発言を返してもらい、返答の途中に送ったものがいつ取り込まれたかを知る
    '--replay-user-messages',
    '--include-partial-messages',
    // 許可の確認を Iolite（起動した側）に stdin/stdout で問い合わせさせる
    '--permission-prompts', 'host',
    '--permission-prompt-tool', 'stdio',
    '--permission-mode', options.permissionMode ?? 'default',
    // 「すべて許可」へ途中から切り替えられるようにする（これだけでは何も許可されない）
    '--allow-dangerously-skip-permissions',
  ];
  if (options.effort) args.push('--effort', options.effort);
  if (options.name) args.push('--name', options.name);
  if (options.model) args.push('--model', options.model);
  if (options.resumeSessionId) {
    args.push('--resume', options.resumeSessionId);
    if (options.forkSession) args.push('--fork-session');
  }
  if (options.appendSystemPrompt) args.push('--append-system-prompt', options.appendSystemPrompt);
  if (options.appendSystemPromptFile) args.push('--append-system-prompt-file', options.appendSystemPromptFile);
  if (options.mcpConfigPath) args.push('--mcp-config', options.mcpConfigPath);
  if (options.addDirs?.length) args.push('--add-dir', ...options.addDirs);
  if (options.allowedTools?.length) args.push('--allowedTools', options.allowedTools.join(','));
  return args;
}

/**
 * Claude Code CLI を子プロセスとして起動し、stream-json でやりとりするセッション。
 * 改変していない CLI を、作者自身のログイン（サブスクリプション）のまま動かす。
 */
export class ClaudeCodeSession implements AgentSession {
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #listeners = new Set<AgentEventListener>();
  readonly #state: TranslateState = {};
  /** 返事待ちの許可の確認（requestId → 元の入力） */
  readonly #pendingPermissions = new Map<string, unknown>();
  /** こちらから送った問い合わせの返事待ち */
  readonly #pendingControls = new Map<string, (response: Json) => void>();
  readonly #exited: Promise<number | null>;

  constructor(options: ClaudeCodeSessionOptions) {
    const binary = options.binaryPath ?? resolveClaudeBinary();
    if (!binary) {
      throw new Error('Claude Code CLI が見つかりません。インストールするか IOLITE_CLAUDE_PATH で場所を指定してください');
    }
    // Windows：入出力がすべてパイプだと、Claude Code はコンソールなしで起動され（CREATE_NO_WINDOW）、
    // それが打つコマンド（bash・PowerShell など）が起動のたびに新しいコンソールの窓を一瞬出してしまう。
    // 何か1つを引き継がせると、隠したコンソール付きで起動され（windowsHide）、子どもはそれを使うので窓が出ない
    const hiddenConsole = process.platform === 'win32' ? openSync(devNull, 'r') : undefined;
    try {
      this.#child = spawn(binary, buildClaudeArgs(options), {
        cwd: options.cwd,
        // ほかのスレッドへの質問（ask_thread）は相手が調べて答えるまで待つので、MCP の道具の待ち時間を長めにする
        env: { ...process.env, MCP_TOOL_TIMEOUT: process.env['MCP_TOOL_TIMEOUT'] ?? String(25 * 60_000) },
        stdio: hiddenConsole === undefined ? ['pipe', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe', hiddenConsole],
        windowsHide: true,
      }) as ChildProcessWithoutNullStreams;
    } finally {
      if (hiddenConsole !== undefined) closeSync(hiddenConsole);
    }

    this.#exited = new Promise((resolve) => {
      this.#child.on('error', (err) => {
        this.#emit({ type: 'stderr', text: `起動に失敗しました: ${err.message}` });
        resolve(null);
      });
      this.#child.on('exit', (code) => resolve(code));
    });
    void this.#exited.then((code) => this.#emit({ type: 'exited', code }));

    this.#child.stderr.setEncoding('utf8');
    this.#child.stderr.on('data', (text: string) => this.#emit({ type: 'stderr', text }));
    // CLI が先に終わったあとに書き込むと EPIPE が起きる。終了は exited で伝わるので、ここでは受け止めるだけ
    this.#child.stdin.on('error', () => undefined);

    createInterface({ input: this.#child.stdout }).on('line', (line) => this.#handleLine(line));

    // 最初に initialize を送る（Agent SDK と同じ手順）
    void this.#request({ subtype: 'initialize' });
    // 思考の中身を「要約」で送ってもらう（既定では送られない。デスクトップアプリと同じ見せ方にする）
    void this.#request({ subtype: 'set_max_thinking_tokens', thinking_display: 'summarized' });
  }

  on(listener: AgentEventListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  send(text: string, images?: readonly ImageInput[], uuid?: string): void {
    this.#write(userMessage(text, images, uuid));
  }

  async getUsage(): Promise<RateLimitWindow[]> {
    const response = await Promise.race([
      this.#request({ subtype: 'get_usage' }),
      new Promise<Json>((resolve) => setTimeout(() => resolve({}), 10_000).unref()),
    ]);
    return response['subtype'] === 'success' ? parseUsageWindows(response['response']) : [];
  }

  async cancelQueued(uuid: string): Promise<boolean> {
    const response = await Promise.race([
      this.#request({ subtype: 'cancel_async_message', message_uuid: uuid }),
      new Promise<Json>((resolve) => setTimeout(() => resolve({}), 5_000).unref()),
    ]);
    const body = response['response'];
    return typeof body === 'object' && body !== null && (body as Json)['cancelled'] === true;
  }

  respondPermission(requestId: string, decision: PermissionDecision): void {
    if (!this.#pendingPermissions.has(requestId)) return;
    const input = this.#pendingPermissions.get(requestId);
    this.#pendingPermissions.delete(requestId);
    this.#write(permissionResponse(requestId, decision, input));
  }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    await this.#control({ subtype: 'set_permission_mode', mode });
  }

  async setModel(model: string | undefined): Promise<void> {
    await this.#control({ subtype: 'set_model', model: model ?? 'default' });
  }

  async setEffort(effort: Effort | undefined): Promise<void> {
    // 決まった問い合わせはないので、起動時のフラグと同じ設定をその場で当てる（ユーザーの settings.json は変えない）
    await this.#control({ subtype: 'apply_flag_settings', settings: { effortLevel: effort ?? null } });
  }

  async rename(name: string): Promise<void> {
    await this.#control({ subtype: 'rename_session', title: name, source: 'host' });
  }

  /** 問い合わせを送り、失敗ならエラーにする */
  async #control(request: Json): Promise<void> {
    // CLI が落ちていると返事が来ないので、待ちすぎない
    const response = await Promise.race([
      this.#request(request),
      new Promise<Json>((resolve) =>
        setTimeout(() => resolve({ subtype: 'error', error: 'Claude Code から返事がありません' }), 10_000).unref(),
      ),
    ]);
    if (response['subtype'] === 'error') {
      throw new Error(typeof response['error'] === 'string' ? response['error'] : '切り替えに失敗しました');
    }
  }

  async interrupt(): Promise<void> {
    await this.#request({ subtype: 'interrupt' });
  }

  async close(): Promise<number | null> {
    if (this.#child.exitCode === null) this.#child.stdin.end();
    // stdin を閉じても終わらないときは止める
    const timer = setTimeout(() => this.#child.kill(), 5000);
    const code = await this.#exited;
    clearTimeout(timer);
    return code;
  }

  #emit(event: AgentEvent): void {
    for (const listener of this.#listeners) listener(event);
  }

  #write(message: Json): void {
    if (!this.#child.stdin.writable) return;
    this.#child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  #request(request: Json): Promise<Json> {
    const id = randomUUID();
    return new Promise((resolve) => {
      this.#pendingControls.set(id, resolve);
      this.#write(controlRequest(id, request));
    });
  }

  #handleLine(line: string): void {
    const msg = parseLine(line);
    if (!msg) return;

    if (msg['type'] === 'control_response') {
      const response = msg['response'];
      if (typeof response === 'object' && response !== null && !Array.isArray(response)) {
        const id = (response as Json)['request_id'];
        const resolve = typeof id === 'string' ? this.#pendingControls.get(id) : undefined;
        if (typeof id === 'string' && resolve) {
          this.#pendingControls.delete(id);
          resolve(response as Json);
        }
      }
      return;
    }

    // 答える前に止めたなどで、許可の確認が取り消された
    if (msg['type'] === 'control_cancel_request') {
      const requestId = msg['request_id'];
      if (typeof requestId === 'string' && this.#pendingPermissions.delete(requestId)) this.#emit({ type: 'permission_cancelled', requestId });
      return;
    }

    if (msg['type'] === 'control_request') {
      const permission = readPermissionRequest(msg);
      if (permission) {
        this.#pendingPermissions.set(permission.requestId, permission.input);
        this.#emit({ type: 'permission_request', ...permission });
        return;
      }
      const requestId = msg['request_id'];
      const request = msg['request'];
      const subtype =
        typeof request === 'object' && request !== null ? String((request as Json)['subtype']) : '不明';
      if (typeof requestId === 'string') this.#write(unsupportedResponse(requestId, subtype));
      return;
    }

    for (const event of translate(msg, this.#state)) this.#emit(event);
  }
}
