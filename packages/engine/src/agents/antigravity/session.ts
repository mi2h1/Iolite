/**
 * Antigravity CLI（agy）のセッション。`agy acp`（ACP：stdio の JSON-RPC 2.0）で動かす。
 * - ログインは agy 自身が持つ（Iolite はログインの情報に触らない）
 * - 引き継ぎ（再開パケット）は agy の拡張 `_meta.antigravity.systemPrompt.append` で渡す
 * - Iolite の道具（MCP サーバー iolite）は session/new の mcpServers で渡す
 * - 返答の途中に送った発言は、ACP の steering（返答中の session/prompt）でその返答に取り込ませる
 */
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { devNull } from 'node:os';
import {
  AGY_DEFAULT_MODEL,
  type AgentEvent,
  type AgentEventListener,
  type AgentSession,
  type ContextUsage,
  type Effort,
  type ImageInput,
  type PermissionDecision,
  type PermissionMode,
  type RunSettings,
} from '../types.ts';
import { fromAgyMode, isObj, mapTool, toAcpMcpServers, toAgyMode, toolResultImages, toolResultText, toPlanItems, toThoughtLevel } from './acp.ts';
import { resolveAgyBinary } from './resolve-binary.ts';

type Json = Record<string, unknown>;

export interface AntigravitySessionOptions {
  cwd: string;
  /** 再開パケットを書いたファイル（システムへの指示として足す） */
  appendSystemPromptFile: string;
  /** MCP サーバー iolite の設定ファイル（Claude Code 向けの形。ACP の形に変えて渡す） */
  mcpConfigPath: string;
  run: RunSettings;
  /** 作業フォルダのほかに読んでよいフォルダ（添付の置き場） */
  addDirs: string[];
  binaryPath?: string;
  /** 確認なしで使わせる道具（画面での名前。mcp__iolite__… など） */
  allowedTools?: readonly string[];
  /** 契約のプラン（Google AI Pro など）が分かったとき */
  onTier?: (name: string) => void;
}


export class AntigravitySession implements AgentSession {
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #listeners = new Set<AgentEventListener>();
  readonly #pending = new Map<number, (msg: Json) => void>();
  /** 許可の確認：JSON-RPC の id → 選べる答え（optionId と種類） */
  readonly #permissions = new Map<string, { id: number | string; options: { optionId: string; kind: string }[] }>();
  readonly #exited: Promise<number | null>;
  readonly #ready: Promise<string | undefined>;
  #nextId = 0;
  #sessionId: string | undefined;
  /** 返答の途中か（途中の送信は steering になる） */
  #turnActive = false;
  /** いまの返答で届いた文（ブロックごと）と、最後のコンテキストの使用量 */
  #text = '';
  #allText: string[] = [];
  #messageId: string | undefined;
  #thinking = false;
  #usage: ContextUsage | undefined;
  /** 道具の呼び出しで、結果をまだ知らせていないもの */
  readonly #openTools = new Set<string>();
  readonly #allowed: Set<string>;

  constructor(options: AntigravitySessionOptions) {
    this.#allowed = new Set(options.allowedTools ?? []);
    const binary = options.binaryPath ?? resolveAgyBinary();
    if (!binary) throw new Error('Antigravity CLI（agy）が見つかりません。インストールするか IOLITE_AGY_PATH で場所を指定してください');
    const args = ['acp', ...(options.run.permissionMode === 'bypassPermissions' ? ['--dangerously-skip-permissions'] : [])];
    // コマンドの窓が出ないよう、隠したコンソール付きで起動する（Claude Code と同じ）
    const hidden = process.platform === 'win32' ? openSync(devNull, 'r') : undefined;
    try {
      this.#child = spawn(binary, args, {
        cwd: options.cwd,
        stdio: hidden === undefined ? ['pipe', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe', hidden],
        windowsHide: true,
      }) as ChildProcessWithoutNullStreams;
    } finally {
      if (hidden !== undefined) closeSync(hidden);
    }
    this.#exited = new Promise((resolve) => {
      this.#child.on('error', (err) => {
        this.#emit({ type: 'stderr', text: `起動に失敗しました: ${err.message}` });
        resolve(null);
      });
      this.#child.on('exit', (code) => {
        this.#emit({ type: 'exited', code });
        resolve(code);
      });
    });
    let buffer = '';
    this.#child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      buffer += chunk;
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line) this.#handleLine(line);
      }
    });
    this.#child.stderr.setEncoding('utf8').on('data', (t: string) => this.#emit({ type: 'stderr', text: t }));
    this.#ready = this.#start(options).catch((err: unknown) => {
      this.#emit({ type: 'stderr', text: `Antigravity のセッションを始められませんでした: ${(err as Error).message}` });
      return undefined;
    });
  }

  on(listener: AgentEventListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** 初期化・セッションの開始・権限のモードとモデルの適用 */
  async #start(options: AntigravitySessionOptions): Promise<string | undefined> {
    await this.#request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    });
    const [packet, mcp] = await Promise.all([
      readFile(options.appendSystemPromptFile, 'utf8').catch(() => ''),
      readFile(options.mcpConfigPath, 'utf8')
        .then((t) => JSON.parse(t) as unknown)
        .catch(() => undefined),
    ]);
    const res = await this.#request('session/new', {
      cwd: options.cwd,
      mcpServers: toAcpMcpServers(mcp),
      additionalDirectories: options.addDirs,
      ...(packet ? { _meta: { antigravity: { systemPrompt: { append: packet } } } } : {}),
    });
    const result = isObj(res['result']) ? res['result'] : undefined;
    const sessionId = typeof result?.['sessionId'] === 'string' ? result['sessionId'] : undefined;
    if (!sessionId) throw new Error(errorText(res) ?? 'セッションを作れませんでした');
    this.#sessionId = sessionId;
    const meta = isObj(result?.['_meta']) && isObj(result['_meta']['antigravity']) ? result['_meta']['antigravity'] : undefined;
    const tier = meta && isObj(meta['tier']) && typeof meta['tier']['name'] === 'string' ? meta['tier']['name'] : undefined;
    if (tier) options.onTier?.(tier);
    this.#emit({ type: 'session_started', sessionId, model: options.run.model ?? AGY_DEFAULT_MODEL, cwd: options.cwd });
    await this.#applyRun(options.run);
    return sessionId;
  }

  async #applyRun(run: RunSettings): Promise<void> {
    await this.setPermissionMode(run.permissionMode).catch(() => undefined);
    await this.setModel(run.model).catch(() => undefined);
    await this.setEffort(run.effort).catch(() => undefined);
  }

  send(text: string, images?: readonly ImageInput[], uuid?: string): void {
    void (async () => {
      const sessionId = await this.#ready;
      if (!sessionId) {
        this.#emit({ type: 'turn_completed', isError: true, resultText: 'Antigravity のセッションを始められませんでした' });
        return;
      }
      const prompt = [
        ...(images ?? []).map((img) => ({ type: 'image', mimeType: img.mediaType, data: img.data })),
        { type: 'text', text },
      ];
      // 返答の途中なら、その返答に取り込ませる（ACP の steering）
      if (this.#turnActive) {
        if (uuid) this.#emit({ type: 'user_replayed', uuid });
        void this.#request('session/prompt', { sessionId, prompt });
        return;
      }
      this.#turnActive = true;
      this.#text = '';
      this.#allText = [];
      this.#messageId = undefined;
      this.#thinking = false;
      this.#emit({ type: 'requesting' });
      const res = await this.#request('session/prompt', { sessionId, prompt });
      this.#flushText();
      this.#finishThinking();
      // 結果の来ていない道具は、止まったものとして閉じる
      for (const id of this.#openTools) this.#emit({ type: 'tool_result', toolUseId: id, content: '', isError: true });
      this.#openTools.clear();
      this.#turnActive = false;
      const result = isObj(res['result']) ? res['result'] : undefined;
      const stop = typeof result?.['stopReason'] === 'string' ? result['stopReason'] : undefined;
      const error = errorText(res);
      this.#emit({
        type: 'turn_completed',
        isError: !!error || (stop !== undefined && stop !== 'end_turn' && stop !== 'cancelled'),
        resultText: error ?? this.#allText.join('\n\n'),
        ...(this.#usage ? { contextUsage: this.#usage } : {}),
      });
    })();
  }

  respondPermission(requestId: string, decision: PermissionDecision): void {
    const pending = this.#permissions.get(requestId);
    if (!pending) return;
    this.#permissions.delete(requestId);
    const want = decision.behavior === 'allow' ? 'allow_once' : 'reject_once';
    const option = pending.options.find((o) => o.kind === want) ?? pending.options.find((o) => o.kind.startsWith(want.split('_')[0]!));
    this.#write({
      jsonrpc: '2.0',
      id: pending.id,
      result: option ? { outcome: { outcome: 'selected', optionId: option.optionId } } : { outcome: { outcome: 'cancelled' } },
    });
  }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    const sessionId = this.#sessionId ?? (await this.#ready);
    if (!sessionId) return;
    await this.#request('session/set_mode', { sessionId, modeId: toAgyMode(mode) });
  }

  async setModel(model: string | undefined): Promise<void> {
    const sessionId = this.#sessionId ?? (await this.#ready);
    if (!sessionId) return;
    await this.#request('session/set_config_option', { sessionId, configId: 'model', value: model ?? AGY_DEFAULT_MODEL });
  }

  async setEffort(effort: Effort | undefined): Promise<void> {
    const level = toThoughtLevel(effort);
    const sessionId = this.#sessionId ?? (await this.#ready);
    if (!sessionId || !level) return;
    await this.#request('session/set_config_option', { sessionId, configId: 'thought_level', value: level });
  }

  async interrupt(): Promise<void> {
    if (!this.#sessionId) return;
    // 答えていない許可の確認は取り消してから止める
    for (const [key, p] of this.#permissions) {
      this.#write({ jsonrpc: '2.0', id: p.id, result: { outcome: { outcome: 'cancelled' } } });
      this.#permissions.delete(key);
    }
    this.#write({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: this.#sessionId } });
  }

  async close(): Promise<number | null> {
    if (this.#child.exitCode === null) this.#child.stdin.end();
    const timer = setTimeout(() => this.#child.kill(), 3000);
    const code = await this.#exited;
    clearTimeout(timer);
    return code;
  }

  // ---- 内側 ----

  #emit(event: AgentEvent): void {
    for (const l of [...this.#listeners]) l(event);
  }

  #write(message: Json): void {
    if (!this.#child.stdin.writable) return;
    this.#child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  #request(method: string, params: Json): Promise<Json> {
    const id = ++this.#nextId;
    return new Promise((resolve) => {
      this.#pending.set(id, resolve);
      this.#write({ jsonrpc: '2.0', id, method, params });
    });
  }

  /** まとまった文を1ブロックとして知らせる */
  #flushText(): void {
    if (!this.#text) return;
    this.#emit({ type: 'assistant_text', text: this.#text });
    this.#allText.push(this.#text);
    this.#text = '';
  }

  #finishThinking(): void {
    this.#thinking = false;
  }

  #handleLine(line: string): void {
    let msg: Json;
    try {
      const v: unknown = JSON.parse(line);
      if (!isObj(v)) return;
      msg = v;
    } catch {
      return;
    }
    // こちらの問い合わせへの返事
    if (typeof msg['id'] === 'number' && !('method' in msg)) {
      const resolve = this.#pending.get(msg['id']);
      if (resolve) {
        this.#pending.delete(msg['id']);
        resolve(msg);
      }
      return;
    }
    const method = msg['method'];
    const params = isObj(msg['params']) ? msg['params'] : {};
    // agy からの問い合わせ（許可の確認）
    if (method === 'session/request_permission' && msg['id'] !== undefined) {
      const id = msg['id'] as number | string;
      const toolCall = isObj(params['toolCall']) ? params['toolCall'] : {};
      const options = Array.isArray(params['options'])
        ? params['options'].flatMap((o) =>
            isObj(o) && typeof o['optionId'] === 'string' ? [{ optionId: o['optionId'], kind: String(o['kind'] ?? '') }] : [],
          )
        : [];
      const requestId = `agy-${String(id)}`;
      this.#permissions.set(requestId, { id, options });
      const tool = mapTool(String(toolCall['name'] ?? toolCall['title'] ?? ''), toolCall['args'] ?? toolCall['rawInput']);
      // Iolite の道具など、確認なしで使わせるものはその場で許可する
      if (this.#allowed.has(tool.name)) {
        this.respondPermission(requestId, { behavior: 'allow' });
        return;
      }
      this.#emit({
        type: 'permission_request',
        requestId,
        toolName: tool.name,
        ...(typeof toolCall['toolCallId'] === 'string' ? { toolUseId: toolCall['toolCallId'] } : {}),
        input: tool.input,
        ...(typeof toolCall['title'] === 'string' ? { description: toolCall['title'] } : {}),
      });
      return;
    }
    if (typeof method === 'string' && msg['id'] !== undefined) {
      // 知らない問い合わせ（ファイルの読み書き・端末など）は断る（agy は自分で行う）
      this.#write({ jsonrpc: '2.0', id: msg['id'] as number | string, error: { code: -32601, message: 'Iolite は対応していません' } });
      return;
    }
    if (method === 'session/update' && isObj(params['update'])) this.#handleUpdate(params['update']);
  }

  #handleUpdate(u: Json): void {
    const kind = u['sessionUpdate'];
    const text = isObj(u['content']) && typeof u['content']['text'] === 'string' ? u['content']['text'] : '';
    switch (kind) {
      case 'agent_message_chunk': {
        this.#finishThinking();
        const messageId = typeof u['messageId'] === 'string' ? u['messageId'] : undefined;
        if (messageId && this.#messageId && messageId !== this.#messageId) this.#flushText();
        this.#messageId = messageId ?? this.#messageId;
        if (text) {
          this.#text += text;
          this.#emit({ type: 'text_delta', text });
        }
        return;
      }
      case 'agent_thought_chunk':
        if (!this.#thinking) {
          this.#thinking = true;
          this.#emit({ type: 'thinking' });
        }
        if (text) this.#emit({ type: 'thinking_delta', text });
        return;
      case 'tool_call': {
        this.#flushText();
        this.#finishThinking();
        const id = String(u['toolCallId'] ?? '');
        const tool = mapTool(String(u['name'] ?? u['title'] ?? ''), u['args'] ?? u['rawInput']);
        this.#openTools.add(id);
        // agy 自身のやることリストは、Iolite のやることリストとして知らせる
        if (u['name'] === 'update_steps') {
          const args = isObj(u['args']) ? u['args'] : isObj(u['rawInput']) ? u['rawInput'] : {};
          const items = toPlanItems(args['steps']);
          if (items) this.#emit({ type: 'agent_plan', items });
        }
        this.#emit({ type: 'tool_call', toolUseId: id, name: tool.name, input: tool.input });
        if (u['status'] === 'completed' || u['status'] === 'failed') this.#toolDone(u);
        return;
      }
      case 'tool_call_update':
        if (u['status'] === 'completed' || u['status'] === 'failed') this.#toolDone(u);
        return;
      case 'usage_update': {
        const used = typeof u['used'] === 'number' ? u['used'] : undefined;
        const size = typeof u['size'] === 'number' ? u['size'] : undefined;
        if (used !== undefined && size) this.#usage = { used, size, ratio: used / size };
        return;
      }
      case 'plan': {
        const items = toPlanItems(u['entries']);
        if (items) this.#emit({ type: 'agent_plan', items });
        return;
      }
      case 'current_mode_update': {
        const mode = typeof u['currentModeId'] === 'string' ? fromAgyMode(u['currentModeId']) : undefined;
        if (mode) this.#emit({ type: 'mode_changed', mode });
        return;
      }
      default:
        return;
    }
  }

  #toolDone(u: Json): void {
    const id = String(u['toolCallId'] ?? '');
    if (!this.#openTools.has(id)) return;
    this.#openTools.delete(id);
    const images = toolResultImages(u);
    this.#emit({
      type: 'tool_result',
      toolUseId: id,
      content: toolResultText(u),
      isError: u['status'] === 'failed',
      ...(images.length ? { images } : {}),
    });
  }
}

function errorText(res: Json): string | undefined {
  const err = res['error'];
  return isObj(err) && typeof err['message'] === 'string' ? err['message'] : undefined;
}
