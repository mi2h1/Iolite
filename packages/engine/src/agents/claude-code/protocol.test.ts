import { describe, expect, it } from 'vitest';
import {
  computeContextUsage,
  parseLine,
  permissionResponse,
  userMessage,
  readPermissionRequest,
  translate,
  type TranslateState,
} from './protocol.ts';

// CLI 2.1.353 の実際の出力をもとに、必要な部分だけ残したもの
const init = {
  type: 'system',
  subtype: 'init',
  cwd: 'C:\\work',
  session_id: 'sess-1',
  model: 'claude-haiku-5-5',
};

const result = {
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: '作成しました。',
  total_cost_usd: 0.01,
  usage: {
    iterations: [
      { input_tokens: 2, output_tokens: 29, cache_read_input_tokens: 45173, cache_creation_input_tokens: 2372 },
    ],
  },
  modelUsage: {
    'claude-haiku-5-5': { contextWindow: 1_000_000 },
    'claude-sonnet-5-5': { contextWindow: 200_000 },
  },
};

describe('parseLine', () => {
  it('JSON のオブジェクトだけを読む', () => {
    expect(parseLine('{"type":"x"}')).toEqual({ type: 'x' });
    expect(parseLine('')).toBeUndefined();
    expect(parseLine('not json')).toBeUndefined();
    expect(parseLine('[1,2]')).toBeUndefined();
  });
});

describe('translate', () => {
  it('system/init でセッション開始を伝え、モデル名を覚える', () => {
    const state: TranslateState = {};
    expect(translate(init, state)).toEqual([
      { type: 'session_started', sessionId: 'sess-1', model: 'claude-haiku-5-5', cwd: 'C:\\work' },
    ]);
    expect(state.model).toBe('claude-haiku-5-5');
  });

  it('文字のストリーミングと考え中を伝える', () => {
    const delta = {
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'こん' } },
    };
    const thinking = {
      type: 'stream_event',
      event: { type: 'content_block_start', content_block: { type: 'thinking', thinking: '' } },
    };
    expect(translate(delta, {})).toEqual([{ type: 'text_delta', text: 'こん' }]);
    expect(translate(thinking, {})).toEqual([{ type: 'thinking' }]);
  });

  it('裏で動いている作業の一覧を伝える', () => {
    const msg = {
      type: 'system',
      subtype: 'background_tasks_changed',
      tasks: [{ task_id: 'b1', task_type: 'local_bash', description: 'テストを動かす', start_time: 5 }],
    };
    expect(translate(msg, {})).toEqual([{ type: 'background_tasks', tasks: [{ id: 'b1', description: 'テストを動かす', startedAt: 5 }] }]);
    expect(translate({ ...msg, tasks: [] }, {})).toEqual([{ type: 'background_tasks', tasks: [] }]);
  });

  it('サブエージェントの中のことは、本人の返答や操作と分けて伝える', () => {
    const child = (type: string, content: unknown[]) => translate({ type, parent_tool_use_id: 'p', message: { content } }, {});
    const sub = (update: unknown) => ({ type: 'subagent', id: 'p', update });
    expect(
      child('assistant', [
        { type: 'thinking', thinking: '' },
        { type: 'text', text: '報告' },
        { type: 'tool_use', id: 'b', name: 'Bash', input: { command: 'x'.repeat(9000) } },
      ]),
    ).toEqual([
      sub({ kind: 'thinking' }),
      sub({ kind: 'text', text: '報告' }),
      sub({ kind: 'tool_call', toolUseId: 'b', name: 'Bash', input: { command: `${'x'.repeat(8000)}\n…（以下省略）` } }),
    ]);
    expect(child('user', [{ type: 'tool_result', tool_use_id: 'b', content: 'ok' }])).toEqual([
      sub({ kind: 'tool_result', toolUseId: 'b', content: 'ok', isError: false }),
    ]);
    expect(translate({ type: 'stream_event', parent_tool_use_id: 'p', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'a' } } }, {})).toEqual([]);
  });

  it('サブエージェントの始まり・途中・終わりを伝える。裏のコマンドの始まりは伝えない', () => {
    const task = (subtype: string, extra: object) => translate({ type: 'system', subtype, task_id: 't', tool_use_id: 'p', ...extra }, {});
    expect(task('task_started', { task_type: 'local_bash', description: 'x' })).toEqual([]);
    expect(task('task_started', { task_type: 'local_agent', description: '調べもの', prompt: '調べて', subagent_type: 'Explore' })).toEqual([
      { type: 'subagent', id: 'p', update: { kind: 'started', taskId: 't', title: '調べもの', prompt: '調べて', agentType: 'Explore' } },
    ]);
    expect(task('task_progress', { description: 'a を読む', usage: { total_tokens: 5, tool_uses: 1 } })).toEqual([
      { type: 'subagent', id: 'p', update: { kind: 'progress', step: 'a を読む', tools: 1, tokens: 5 } },
    ]);
    expect(task('task_notification', { status: 'completed' })).toEqual([{ type: 'subagent', id: 'p', update: { kind: 'finished', status: 'completed' } }]);
  });

  it('ツールの入力を組み立て始めたことを伝える', () => {
    const start = {
      type: 'stream_event',
      event: { type: 'content_block_start', content_block: { type: 'tool_use', id: 't', name: 'Write', input: {} } },
    };
    expect(translate(start, {})).toEqual([{ type: 'tool_preparing', name: 'Write' }]);
  });

  it('assistant の text と tool_use を分けて伝える（thinking は捨てる）', () => {
    const msg = {
      type: 'assistant',
      message: {
        content: [
          { type: 'thinking', thinking: '', signature: 'x' },
          { type: 'text', text: 'ファイルを作ります' },
          { type: 'tool_use', id: 'toolu_1', name: 'Write', input: { file_path: 'a.txt' } },
        ],
      },
    };
    expect(translate(msg, {})).toEqual([
      { type: 'assistant_text', text: 'ファイルを作ります' },
      { type: 'tool_call', toolUseId: 'toolu_1', name: 'Write', input: { file_path: 'a.txt' } },
    ]);
  });

  it('受け取った発言の返し（--replay-user-messages）は、uuid だけ伝える', () => {
    const msg = { type: 'user', uuid: 'u-1', isReplay: true, message: { content: [{ type: 'text', text: '追記' }] } };
    expect(translate(msg, {})).toEqual([{ type: 'user_replayed', uuid: 'u-1' }]);
    expect(userMessage('追記', [], 'u-1')).toMatchObject({ type: 'user', uuid: 'u-1' });
  });

  it('ツールの結果の画像（スクリーンショットなど）を取り出して伝える', () => {
    const msg = {
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'toolu_9',
            content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }, { type: 'text', text: '画面の大きさ 800×600' }],
          },
        ],
      },
    };
    expect(translate(msg, {})).toEqual([
      {
        type: 'tool_result',
        toolUseId: 'toolu_9',
        content: '[image]\n画面の大きさ 800×600',
        isError: false,
        images: [{ mediaType: 'image/png', data: 'AAAA' }],
      },
    ]);
  });

  it('ツールの結果を文字列にして伝える', () => {
    const msg = {
      type: 'user',
      message: {
        content: [
          { type: 'tool_result', tool_use_id: 'toolu_1', content: 'hi', is_error: false },
          { type: 'tool_result', tool_use_id: 'toolu_2', content: [{ type: 'text', text: 'a' }, { type: 'image' }], is_error: true },
        ],
      },
    };
    expect(translate(msg, {})).toEqual([
      { type: 'tool_result', toolUseId: 'toolu_1', content: 'hi', isError: false },
      { type: 'tool_result', toolUseId: 'toolu_2', content: 'a\n[image]', isError: true },
    ]);
  });

  it('result でやりとりの終わりと使用量を伝える', () => {
    const [event] = translate(result, { model: 'claude-haiku-5-5' });
    expect(event).toMatchObject({ type: 'turn_completed', isError: false, resultText: '作成しました。', costUsd: 0.01 });
  });

  it('利用上限の状況を伝える', () => {
    const msg = {
      type: 'rate_limit_event',
      rate_limit_info: {
        unifiedWindows: {
          five_hour: { utilization: 0.08, resetsAt: 1797834000 },
          seven_day: { utilization: 0.16 },
        },
      },
    };
    expect(translate(msg, {})).toEqual([
      {
        type: 'rate_limit',
        windows: [
          { name: 'five_hour', utilization: 0.08, resetsAt: 1797834000 },
          { name: 'seven_day', utilization: 0.16, resetsAt: undefined },
        ],
      },
    ]);
  });

  it('知らない形は捨てる', () => {
    expect(translate({ type: 'system', subtype: 'post_turn_summary' }, {})).toEqual([]);
    expect(translate({ type: 'something_new' }, {})).toEqual([]);
  });
});

describe('computeContextUsage', () => {
  it('最後のリクエストの入力（キャッシュ含む）＋出力を、そのモデルの大きさで割る', () => {
    const usage = computeContextUsage(result, 'claude-haiku-5-5');
    expect(usage).toEqual({ used: 47576, size: 1_000_000, ratio: 0.047576 });
  });

  it('モデルが分からなければ最大のコンテキストを使う', () => {
    expect(computeContextUsage(result)?.size).toBe(1_000_000);
  });

  it('使用量がなければ undefined', () => {
    expect(computeContextUsage({ type: 'result' })).toBeUndefined();
    expect(computeContextUsage({ usage: { iterations: [] }, modelUsage: {} })).toBeUndefined();
  });
});

describe('許可の確認', () => {
  const request = {
    type: 'control_request',
    request_id: 'req-1',
    request: {
      subtype: 'can_use_tool',
      tool_name: 'Bash',
      input: { command: 'rm a.txt' },
      description: 'Remove a.txt',
    },
  };

  it('can_use_tool を読み取る', () => {
    expect(readPermissionRequest(request)).toEqual({
      requestId: 'req-1',
      toolName: 'Bash',
      toolUseId: undefined,
      input: { command: 'rm a.txt' },
      description: 'Remove a.txt',
    });
    expect(readPermissionRequest({ ...request, request: { subtype: 'interrupt' } })).toBeUndefined();
  });

  it('許可するときは元の入力を返し、拒否するときは理由を返す', () => {
    expect(permissionResponse('req-1', { behavior: 'allow' }, { command: 'ls' })).toEqual({
      type: 'control_response',
      response: { subtype: 'success', request_id: 'req-1', response: { behavior: 'allow', updatedInput: { command: 'ls' } } },
    });
    expect(permissionResponse('req-1', { behavior: 'deny', message: 'だめ' }, {})).toEqual({
      type: 'control_response',
      response: { subtype: 'success', request_id: 'req-1', response: { behavior: 'deny', message: 'だめ' } },
    });
  });
});

describe('質問への答え', () => {
  it('元の入力に answers を足して返す', () => {
    const input = { questions: [{ question: '色は？' }] };
    expect(permissionResponse('q1', { behavior: 'allow', answers: { '色は？': '赤' } }, input)).toMatchObject({
      response: { response: { behavior: 'allow', updatedInput: { ...input, answers: { '色は？': '赤' } } } },
    });
  });
});

describe('権限のモード', () => {
  it('system/status のモードを伝える', () => {
    expect(translate({ type: 'system', subtype: 'status', status: null, permissionMode: 'plan' }, {})).toEqual([
      { type: 'mode_changed', mode: 'plan' },
    ]);
    expect(translate({ type: 'system', subtype: 'status', permissionMode: 'unknown' }, {})).toEqual([]);
  });

  it('計画の承認では、許可と同時にモードを切り替える', () => {
    const msg = permissionResponse('r1', { behavior: 'allow', mode: 'acceptEdits' }, { plan: '計画' });
    expect(msg).toEqual({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: 'r1',
        response: {
          behavior: 'allow',
          updatedInput: { plan: '計画' },
          updatedPermissions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }],
        },
      },
    });
  });
});

describe('userMessage', () => {
  it('画像があれば、画像のあとに文字を並べる', () => {
    expect(userMessage('見て', [{ mediaType: 'image/png', data: 'AAAA' }])).toEqual({
      type: 'user',
      message: {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
          { type: 'text', text: '見て' },
        ],
      },
      parent_tool_use_id: null,
    });
    expect(userMessage('文字だけ')).toMatchObject({ message: { content: '文字だけ' } });
  });
});

describe('思考', () => {
  it('思考の要約の断片と、トークンの見積もりを伝える', () => {
    expect(
      translate({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: '数えている' } } }, {}),
    ).toEqual([{ type: 'thinking_delta', text: '数えている' }]);
    expect(translate({ type: 'system', subtype: 'thinking_tokens', estimated_tokens: 187 }, {})).toEqual([
      { type: 'thinking_tokens', tokens: 187 },
    ]);
  });
});
