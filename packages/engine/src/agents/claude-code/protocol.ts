/**
 * Claude Code CLI の stream-json 形式（`-p --input-format stream-json --output-format stream-json`）と、
 * 共通イベント（AgentEvent）との変換。CLI 2.1.353 で実際の出力を見て書いた。
 * 形式は CLI の版で変わりうるので、知らない形は捨てて先へ進む（落とさない）。
 */
import {
  type AgentEvent,
  type ContextUsage,
  type ImageInput,
  MAX_TOOL_IMAGES,
  PERMISSION_MODES,
  type PermissionDecision,
  type RateLimitWindow,
  type SubagentUpdate,
  type ToolImage,
} from '../types.ts';

export type Json = Record<string, unknown>;

const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** 1行の JSON を読む。JSON でない行は undefined */
export function parseLine(line: string): Json | undefined {
  const trimmed = line.trim();
  if (!trimmed) return undefined;
  try {
    const value: unknown = JSON.parse(trimmed);
    return isObj(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** 変換の途中で覚えておく値 */
export interface TranslateState {
  /** system/init で知らされたモデル名（コンテキストの大きさを引くのに使う） */
  model?: string;
}

/** CLI からのメッセージ1つを共通イベントに変える（control_request は扱わない） */
export function translate(msg: Json, state: TranslateState): AgentEvent[] {
  // サブエージェントの中のもの。本人の返答や操作と混ざらないように分ける
  const parent = str(msg['parent_tool_use_id']);
  if (parent) return translateSubagent(msg, parent);
  switch (msg['type']) {
    case 'system':
      return translateSystem(msg, state);
    case 'stream_event':
      return translateStreamEvent(msg);
    case 'assistant':
      return translateAssistant(msg);
    case 'user': {
      // --replay-user-messages：受け取った発言をそのまま返してくる
      if (msg['isReplay'] === true) {
        const uuid = str(msg['uuid']);
        return uuid ? [{ type: 'user_replayed', uuid }] : [];
      }
      return translateToolResults(msg);
    }
    case 'result':
      return [translateResult(msg, state)];
    case 'rate_limit_event':
      return translateRateLimit(msg);
    default:
      return [];
  }
}

/** サブエージェントの操作の入力・結果で、画面に渡す長さの上限（1つずつが大きいので） */
const SUBAGENT_CLIP = 8000;
const clip = (s: string) => (s.length > SUBAGENT_CLIP ? `${s.slice(0, SUBAGENT_CLIP)}\n…（以下省略）` : s);

function clipInput(input: unknown): unknown {
  if (!isObj(input)) return input;
  return Object.fromEntries(Object.entries(input).map(([k, v]) => [k, typeof v === 'string' ? clip(v) : v]));
}

function translateSubagent(msg: Json, id: string): AgentEvent[] {
  const as = (update: SubagentUpdate): AgentEvent => ({ type: 'subagent', id, update });
  if (msg['type'] === 'user') {
    return translateToolResults(msg).flatMap((e) =>
      e.type === 'tool_result'
        ? [as({ kind: 'tool_result', toolUseId: e.toolUseId, content: clip(e.content), isError: e.isError, ...(e.images ? { images: e.images } : {}) })]
        : [],
    );
  }
  if (msg['type'] !== 'assistant') return [];
  return contentBlocks(msg).flatMap((block): AgentEvent[] => {
    if (block['type'] === 'thinking') return [as({ kind: 'thinking' })];
    if (block['type'] === 'text') {
      const text = str(block['text']);
      return text ? [as({ kind: 'text', text })] : [];
    }
    if (block['type'] !== 'tool_use') return [];
    return [as({ kind: 'tool_call', toolUseId: str(block['id']) ?? '', name: str(block['name']) ?? '', input: clipInput(block['input']) })];
  });
}

/** 裏の作業の始まり・途中・終わりの知らせのうち、サブエージェントのもの（コマンドの分は一覧だけで足りる） */
function translateTask(msg: Json): AgentEvent[] {
  const id = str(msg['tool_use_id']);
  if (!id) return [];
  if (msg['subtype'] === 'task_started') {
    if (msg['task_type'] !== 'local_agent') return [];
    const prompt = str(msg['prompt']);
    const agentType = str(msg['subagent_type']);
    return [
      {
        type: 'subagent',
        id,
        update: {
          kind: 'started',
          taskId: str(msg['task_id']) ?? '',
          title: str(msg['description']) ?? '',
          ...(prompt ? { prompt } : {}),
          ...(agentType ? { agentType } : {}),
        },
      },
    ];
  }
  if (msg['subtype'] === 'task_progress') {
    const usage = isObj(msg['usage']) ? msg['usage'] : {};
    const step = str(msg['description']);
    const tools = num(usage['tool_uses']);
    const tokens = num(usage['total_tokens']);
    return [
      {
        type: 'subagent',
        id,
        update: { kind: 'progress', ...(step ? { step } : {}), ...(tools === undefined ? {} : { tools }), ...(tokens === undefined ? {} : { tokens }) },
      },
    ];
  }
  const status = msg['status'];
  return [{ type: 'subagent', id, update: { kind: 'finished', status: status === 'completed' || status === 'failed' ? status : 'stopped' } }];
}

function translateSystem(msg: Json, state: TranslateState): AgentEvent[] {
  const subtype = msg['subtype'];
  if (subtype === 'init') {
    const model = str(msg['model']) ?? '';
    state.model = model;
    return [
      {
        type: 'session_started',
        sessionId: str(msg['session_id']) ?? '',
        model,
        cwd: str(msg['cwd']) ?? '',
      },
    ];
  }
  if (subtype === 'task_started' || subtype === 'task_progress' || subtype === 'task_notification') return translateTask(msg);
  if (subtype === 'background_tasks_changed') {
    const tasks = arr(msg['tasks']).filter(isObj).map((t) => {
      const startedAt = num(t['start_time']);
      return { id: str(t['task_id']) ?? '', description: str(t['description']) ?? '', ...(t['task_type'] === 'local_agent' ? { kind: 'agent' as const } : {}), ...(startedAt === undefined ? {} : { startedAt }) };
    });
    return [{ type: 'background_tasks', tasks }];
  }
  if (subtype === 'thinking_tokens') {
    const tokens = num(msg['estimated_tokens']);
    return tokens === undefined ? [] : [{ type: 'thinking_tokens', tokens }];
  }
  if (subtype === 'status') {
    const events: AgentEvent[] = [];
    const mode = PERMISSION_MODES.find((m) => m === msg['permissionMode']);
    if (mode) events.push({ type: 'mode_changed', mode });
    if (msg['status'] === 'requesting') events.push({ type: 'requesting' });
    return events;
  }
  return [];
}

function translateStreamEvent(msg: Json): AgentEvent[] {
  const event = msg['event'];
  if (!isObj(event)) return [];
  if (event['type'] === 'content_block_start') {
    const block = event['content_block'];
    if (isObj(block) && block['type'] === 'thinking') return [{ type: 'thinking' }];
    if (isObj(block) && block['type'] === 'tool_use') return [{ type: 'tool_preparing', name: str(block['name']) ?? '' }];
    return [];
  }
  if (event['type'] === 'content_block_delta') {
    const delta = event['delta'];
    if (isObj(delta) && delta['type'] === 'text_delta') {
      const text = str(delta['text']);
      if (text) return [{ type: 'text_delta', text }];
    }
    if (isObj(delta) && delta['type'] === 'thinking_delta') {
      const text = str(delta['thinking']);
      if (text) return [{ type: 'thinking_delta', text }];
    }
  }
  return [];
}

function contentBlocks(msg: Json): Json[] {
  const message = msg['message'];
  if (!isObj(message)) return [];
  return arr(message['content']).filter(isObj);
}

function translateAssistant(msg: Json): AgentEvent[] {
  const events: AgentEvent[] = [];
  for (const block of contentBlocks(msg)) {
    if (block['type'] === 'text') {
      const text = str(block['text']);
      if (text) events.push({ type: 'assistant_text', text });
    } else if (block['type'] === 'tool_use') {
      events.push({
        type: 'tool_call',
        toolUseId: str(block['id']) ?? '',
        name: str(block['name']) ?? '',
        input: block['input'],
      });
    }
  }
  return events;
}

/** ツール結果の content は文字列か、text ブロックの配列 */
function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content;
  return arr(content)
    .filter(isObj)
    .map((b) => (b['type'] === 'text' ? (str(b['text']) ?? '') : `[${str(b['type']) ?? 'unknown'}]`))
    .join('\n');
}

/** 結果の中の画像（base64）を取り出す */
function toolResultImages(content: unknown): ToolImage[] {
  return arr(content)
    .filter(isObj)
    .flatMap((b): ToolImage[] => {
      if (b['type'] !== 'image' || !isObj(b['source']) || b['source']['type'] !== 'base64') return [];
      const data = str(b['source']['data']);
      return data ? [{ mediaType: str(b['source']['media_type']) ?? 'image/png', data }] : [];
    })
    .slice(0, MAX_TOOL_IMAGES);
}

function translateToolResults(msg: Json): AgentEvent[] {
  return contentBlocks(msg)
    .filter((b) => b['type'] === 'tool_result')
    .map((b) => {
      const images = toolResultImages(b['content']);
      return {
        type: 'tool_result' as const,
        toolUseId: str(b['tool_use_id']) ?? '',
        content: toolResultText(b['content']),
        isError: b['is_error'] === true,
        ...(images.length ? { images } : {}),
      };
    });
}

function translateResult(msg: Json, state: TranslateState): AgentEvent {
  return {
    type: 'turn_completed',
    isError: msg['is_error'] === true,
    resultText: str(msg['result']) ?? '',
    contextUsage: computeContextUsage(msg, state.model),
    costUsd: num(msg['total_cost_usd']),
  };
}

/**
 * result メッセージからコンテキストの使用量を求める。
 * - 使用量：最後のリクエスト（usage.iterations の末尾）の入力（キャッシュ分を含む）＋出力
 *   出力も次のリクエストではコンテキストに入るので足しておく
 * - 大きさ：modelUsage[モデル].contextWindow。モデルが分からなければ最大のもの
 */
export function computeContextUsage(result: Json, model?: string): ContextUsage | undefined {
  const usage = result['usage'];
  if (!isObj(usage)) return undefined;
  const last = arr(usage['iterations']).filter(isObj).at(-1);
  if (!last) return undefined;
  const used =
    (num(last['input_tokens']) ?? 0) +
    (num(last['cache_read_input_tokens']) ?? 0) +
    (num(last['cache_creation_input_tokens']) ?? 0) +
    (num(last['output_tokens']) ?? 0);

  const modelUsage = result['modelUsage'];
  if (!isObj(modelUsage)) return undefined;
  const windowOf = (v: unknown) => (isObj(v) ? num(v['contextWindow']) : undefined);
  let size = model ? windowOf(modelUsage[model]) : undefined;
  if (size === undefined) {
    const sizes = Object.values(modelUsage)
      .map(windowOf)
      .filter((n): n is number => n !== undefined);
    size = sizes.length > 0 ? Math.max(...sizes) : undefined;
  }
  if (!size) return undefined;
  return { used, size, ratio: used / size };
}

function translateRateLimit(msg: Json): AgentEvent[] {
  const info = msg['rate_limit_info'];
  if (!isObj(info)) return [];
  const windows = info['unifiedWindows'];
  if (!isObj(windows)) return [];
  const list: RateLimitWindow[] = [];
  for (const [name, w] of Object.entries(windows)) {
    if (!isObj(w)) continue;
    const utilization = num(w['utilization']);
    if (utilization === undefined) continue;
    list.push({ name, utilization, resetsAt: num(w['resetsAt']) });
  }
  return list.length > 0 ? [{ type: 'rate_limit', windows: list }] : [];
}

// ---- CLI からの問い合わせ（control_request） ----

export interface PermissionRequest {
  requestId: string;
  toolName: string;
  toolUseId?: string;
  input: unknown;
  description?: string;
}

/** control_request のうち、許可の確認（can_use_tool）なら中身を取り出す */
export function readPermissionRequest(msg: Json): PermissionRequest | undefined {
  if (msg['type'] !== 'control_request') return undefined;
  const request = msg['request'];
  const requestId = str(msg['request_id']);
  if (!isObj(request) || !requestId || request['subtype'] !== 'can_use_tool') return undefined;
  return {
    requestId,
    toolName: str(request['tool_name']) ?? '',
    toolUseId: str(request['tool_use_id']),
    input: request['input'],
    description: str(request['description']),
  };
}

// ---- CLI へ送るメッセージ ----

export function userMessage(text: string, images: readonly ImageInput[] = [], uuid?: string): Json {
  const content =
    images.length === 0
      ? text
      : [
          ...images.map((img) => ({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.data } })),
          { type: 'text', text },
        ];
  return { type: 'user', ...(uuid ? { uuid } : {}), message: { role: 'user', content }, parent_tool_use_id: null };
}

export function controlRequest(requestId: string, request: Json): Json {
  return { type: 'control_request', request_id: requestId, request };
}

/** 許可の確認への返事。許可するときは、元の入力をそのまま返す必要がある */
export function permissionResponse(
  requestId: string,
  decision: PermissionDecision,
  originalInput: unknown,
): Json {
  const response =
    decision.behavior === 'allow'
      ? {
          behavior: 'allow',
          // 質問への答えは、入力に answers を足して返す（ないと「回答なし」として扱われる）
          updatedInput: decision.answers && isObj(originalInput) ? { ...originalInput, answers: decision.answers } : originalInput,
          // 計画の承認：許可と同時にモードを切り替える
          ...(decision.mode
            ? { updatedPermissions: [{ type: 'setMode', mode: decision.mode, destination: 'session' }] }
            : {}),
        }
      : { behavior: 'deny', message: decision.message };
  return { type: 'control_response', response: { subtype: 'success', request_id: requestId, response } };
}

/** 対応していない問い合わせへの返事（返さないと CLI が待ち続けるため） */
export function unsupportedResponse(requestId: string, subtype: string): Json {
  return {
    type: 'control_response',
    response: { subtype: 'error', request_id: requestId, error: `Iolite は ${subtype} に未対応です` },
  };
}
