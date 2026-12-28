import type { HostThreadEvent, LogEntry } from '@iolite/engine';
import { describe, expect, it } from 'vitest';
import { type ChatState, chatReducer, chatsReducer, currentActivity, initialChat, onlyQuestions, pendingPermissions, runningToolIds } from './chat-state.ts';

const run = (events: HostThreadEvent[], start: ChatState = initialChat) =>
  events.reduce((s, event) => chatReducer(s, { type: 'event', event }), start);

describe('chatReducer', () => {
  it('流れてきた文字をつなげ、そろった本文で置き換える', () => {
    let s = chatReducer(initialChat, { type: 'local_user', text: 'こんにちは' });
    expect(s.busy).toBe(true);
    s = run([{ type: 'thinking' }], s);
    expect(s.thinking).toBe(true);
    s = run([{ type: 'text_delta', text: 'こん' }, { type: 'text_delta', text: 'にちは' }], s);
    expect(s.thinking).toBe(false);
    expect(s.items.at(-1)).toMatchObject({ kind: 'assistant', text: 'こんにちは', streaming: true });
    s = run([{ type: 'assistant_text', text: 'こんにちは！' }], s);
    expect(s.items.at(-1)).toMatchObject({ kind: 'assistant', text: 'こんにちは！', streaming: false });
    // 考えた分は思考の項目になり、文字が届いた時点で締まる
    expect(s.items.map((i) => i.kind)).toEqual(['user', 'thinking', 'assistant']);
    expect(s.items[1]).toMatchObject({ kind: 'thinking', streaming: false });
  });

  it('思考の要約を少しずつつなげ、トークンの見積もりを付け、返答が来たら締める', () => {
    let s = run([{ type: 'busy', busy: true }]);
    expect(s.turnStartedAt).toBeTypeOf('number');
    s = run(
      [
        { type: 'thinking' },
        { type: 'thinking_delta', text: '数を' },
        { type: 'thinking_delta', text: '数えている' },
        { type: 'thinking_tokens', tokens: 120 },
      ],
      s,
    );
    expect(s.items.at(-1)).toMatchObject({ kind: 'thinking', text: '数を数えている', streaming: true, tokens: 120 });
    s = run([{ type: 'tool_call', toolUseId: 't1', name: 'Read', input: {} }], s);
    expect(s.items.find((i) => i.kind === 'thinking')).toMatchObject({ streaming: false });
  });

  it('ツールの呼び出しに結果を付け、返事が続けば新しい項目にする', () => {
    const s = run([
      { type: 'text_delta', text: '読みます' },
      { type: 'tool_call', toolUseId: 't1', name: 'Read', input: { file_path: 'a.ts' } },
      { type: 'tool_result', toolUseId: 't1', content: '中身', isError: false },
      { type: 'text_delta', text: '読みました' },
    ]);
    expect(s.items.map((i) => i.kind)).toEqual(['assistant', 'tool', 'assistant']);
    expect(s.items[0]).toMatchObject({ streaming: false });
    expect(s.items[1]).toMatchObject({ id: 't1', result: '中身', isError: false });
  });

  it('質問への答えを項目に残し、質問だけを待っているかを見分ける', () => {
    const ask = { type: 'permission_request', requestId: 'q', toolName: 'AskUserQuestion', input: {} } as const;
    const s = run([ask]);
    expect(onlyQuestions(s)).toBe(true);
    expect(onlyQuestions(run([ask, { ...ask, requestId: 'r', toolName: 'Bash' }]))).toBe(false);
    const done = run([ask, { type: 'permission_answered', requestId: 'q', behavior: 'allow', answers: { a: 'b' } }]);
    expect(done.items.at(-1)).toMatchObject({ resolved: 'allow', answers: { a: 'b' } });
    expect(onlyQuestions(done)).toBe(false);
  });

  it('許可の確認を出し、答えたら解決済みにする', () => {
    let s = run([{ type: 'permission_request', requestId: 'r1', toolName: 'Bash', input: { command: 'ls' } }]);
    expect(pendingPermissions(s)).toBe(1);
    s = chatReducer(s, { type: 'permission_resolved', requestId: 'r1', behavior: 'allow' });
    expect(s.items[0]).toMatchObject({ kind: 'permission', resolved: 'allow' });
    expect(pendingPermissions(s)).toBe(0);
  });

  it('終わったら使用量を覚え、中断・エラー・入れ替えはお知らせにする', () => {
    const s = run([
      { type: 'busy', busy: true },
      { type: 'turn_completed', isError: false, resultText: '', contextUsage: { used: 1, size: 10, ratio: 0.1 } },
      { type: 'turn_completed', isError: true, resultText: '' },
      { type: 'session_swapped', reason: 'context', summaryUpdated: true },
      { type: 'error', message: '失敗しました' },
      { type: 'busy', busy: false },
    ]);
    expect(s.context?.ratio).toBe(0.1);
    expect(s.busy).toBe(false);
    expect(s.items.map((i) => (i.kind === 'notice' ? i.tone : i.kind))).toEqual(['info', 'info', 'error']);
  });

  it('履歴は前に、先に届いた項目は後ろに並べ、ID がぶつからない', () => {
    const early = chatReducer(initialChat, { type: 'local_user', text: '新しい発言' });
    const s = chatReducer(early, {
      type: 'history',
      entries: [
        { ts: '', turn: 1, role: 'user', text: '昔の発言' },
        { ts: '', turn: 1, role: 'tool', name: 'Read', input: '{}' },
        { ts: '', turn: 1, role: 'assistant', text: '昔の返事' },
      ],
    });
    expect(s.historyLoaded).toBe(true);
    expect(s.items.map((i) => ('text' in i ? i.text : i.kind))).toEqual(['昔の発言', 'tool', '昔の返事', '新しい発言']);
    expect(new Set(s.items.map((i) => i.id)).size).toBe(4);
  });
});

describe('操作の終わり', () => {
  it('履歴から読んだ操作は終わった扱い。返答が終わったら、結果の届かなかった操作も終わった扱いにする', () => {
    const history = chatReducer(initialChat, {
      type: 'history',
      entries: [{ ts: '', turn: 1, role: 'tool', name: 'Bash', input: '{}' }],
    });
    expect(history.items[0]).toMatchObject({ kind: 'tool', done: true });

    const s = run([
      { type: 'busy', busy: true },
      { type: 'tool_call', toolUseId: 't1', name: 'Bash', input: { command: 'ls' } },
      { type: 'turn_completed', isError: true, resultText: '止めました' },
    ]);
    expect(s.items.find((i) => i.kind === 'tool')).toMatchObject({ done: true });
  });
});

describe('やることリスト', () => {
  it('今回の返答の中ではカードを差し替え、次の返答では新しいカードにする', () => {
    const plan = (status: 'in_progress' | 'completed') => ({ items: [{ content: '調べる', status }], updatedAt: '' });
    let s = chatReducer(initialChat, { type: 'local_user', text: '進めて' });
    s = run([{ type: 'plan_updated', plan: plan('in_progress') }, { type: 'plan_updated', plan: plan('completed') }], s);
    expect(s.items.filter((i) => i.kind === 'plan')).toHaveLength(1);
    expect(s.items.find((i) => i.kind === 'plan')).toMatchObject({ plan: plan('completed') });
    s = chatReducer(s, { type: 'local_user', text: '次' });
    s = run([{ type: 'plan_updated', plan: plan('in_progress') }], s);
    expect(s.items.filter((i) => i.kind === 'plan')).toHaveLength(2);
  });
});

describe('返答の途中の追記', () => {
  it('待ちに出し、取り込まれたら作者の発言にし、取り下げたら消す', () => {
    let s = chatReducer(initialChat, { type: 'local_user', text: '最初' });
    s = run(
      [
        { type: 'busy', busy: true },
        { type: 'queued', id: 'q1', text: '追記1' },
        { type: 'queued', id: 'q2', text: '追記2' },
      ],
      s,
    );
    expect(s.queued.map((q) => q.text)).toEqual(['追記1', '追記2']);
    s = run([{ type: 'queued_consumed', id: 'q1', text: '追記1' }, { type: 'queued_cancelled', id: 'q2', text: '追記2' }], s);
    expect(s.queued).toEqual([]);
    expect(s.items.filter((i) => i.kind === 'user').map((i) => i.kind === 'user' && i.text)).toEqual(['最初', '追記1']);
  });
});

describe('ほかの端末で進んだ会話', () => {
  const entry = (text: string) => ({ role: 'user', text, at: '2026-12-22T00:00:00Z' }) as unknown as LogEntry;
  it('開いている会話を置き換える。返答の途中と、まだ読んでいない会話はそのまま', () => {
    const loaded = chatReducer(initialChat, { type: 'history', entries: [entry('1')] });
    const next = chatReducer(loaded, { type: 'history_refreshed', entries: [entry('1'), entry('2')] });
    expect(next.items.map((i) => i.kind === 'user' && i.text)).toEqual(['1', '2']);
    expect(next.items[0]?.id).toBe(loaded.items[0]?.id);
    const busy = { ...loaded, busy: true };
    expect(chatReducer(busy, { type: 'history_refreshed', entries: [] })).toBe(busy);
    expect(chatReducer(initialChat, { type: 'history_refreshed', entries: [entry('1')] })).toBe(initialChat);
  });
});

describe('並んだ操作の実行中と待機中', () => {
  const tool = (id: string, name: string, result?: string) => ({ kind: 'tool' as const, id, name, input: {}, ...(result === undefined ? {} : { result }) });
  it('終わっていない先頭だけを実行中にする。同時に動く種類が先頭から続けば、それも実行中にする', () => {
    expect([...runningToolIds([tool('a', 'Bash', 'ok'), tool('b', 'Bash'), tool('c', 'Bash')])]).toEqual(['b']);
    expect([...runningToolIds([tool('a', 'Read'), tool('b', 'Grep'), tool('c', 'Edit'), tool('d', 'Read')])]).toEqual(['a', 'b']);
    expect(runningToolIds([tool('a', 'Bash', '')]).size).toBe(0);
  });
});

describe('chatsReducer', () => {
  it('スレッドごとに分けて持つ', () => {
    let s = chatsReducer({}, { threadId: 'a', action: { type: 'local_user', text: 'A' } });
    s = chatsReducer(s, { threadId: 'b', action: { type: 'local_user', text: 'B' } });
    expect(Object.keys(s)).toEqual(['a', 'b']);
    expect(s['a']?.items).toHaveLength(1);
  });
});

describe('サーバーモードのイベント', () => {
  const entry = (role: 'user' | 'assistant', text: string) => ({ ts: '2026-01-01T00:00:00Z', turn: 1, role, text });

  it('途中から開いても、履歴のあとに返答の途中までが並ぶ', () => {
    // 開く前に届いた切れ端は、全体で置き換える
    let s = chatReducer(initialChat, { type: 'event', event: { type: 'text_delta', text: '切れ端' } });
    s = chatReducer(s, {
      type: 'event',
      event: {
        type: 'resync',
        entries: [entry('user', '前'), entry('assistant', '答え')],
        live: {
          startedAt: 123,
          events: [
            { type: 'user_message', text: '次' },
            { type: 'text_delta', text: '途中' },
            { type: 'permission_request', requestId: 'r', toolName: 'Bash', input: {} },
            { type: 'permission_answered', requestId: 'r', behavior: 'allow' },
          ],
        },
      },
    });
    expect(s).toMatchObject({ busy: true, historyLoaded: true, turnStartedAt: 123 });
    expect(s.items.map((i) => ('text' in i ? i.text : i.kind))).toEqual(['前', '答え', '次', '途中', 'permission']);
    expect(s.items.at(-1)).toMatchObject({ resolved: 'allow' });
    expect(new Set(s.items.map((i) => i.id)).size).toBe(5);
  });

  it('返答の途中でなければ、返答中の表示も消える', () => {
    let s = chatReducer(initialChat, { type: 'event', event: { type: 'busy', busy: true } });
    s = chatReducer(s, { type: 'event', event: { type: 'resync', entries: [entry('user', '前')] } });
    expect(s.busy).toBe(false);
  });
});

describe('currentActivity', () => {
  const sent = chatReducer(initialChat, { type: 'local_user', text: '直して' });
  const call: HostThreadEvent = { type: 'tool_call', toolUseId: 't', name: 'Bash', input: {} };
  const result: HostThreadEvent = { type: 'tool_result', toolUseId: 't', content: '', isError: false };

  it('返答中でなければ出さない', () => {
    expect(currentActivity(initialChat)).toBeUndefined();
    expect(currentActivity(run([{ type: 'turn_completed', isError: false, resultText: '' }, { type: 'busy', busy: false }], sent))).toBeUndefined();
  });

  it('送ってから届くまで・操作と操作の間・返答のあとの整理中に出す', () => {
    expect(currentActivity(sent)).toEqual({ phase: '準備中' });
    expect(currentActivity(run([{ type: 'requesting' }], sent))).toEqual({ phase: '考え中' });
    expect(currentActivity(run([call, result], sent))).toEqual({ phase: '考え中' });
    expect(currentActivity(run([{ type: 'turn_completed', isError: false, resultText: '' }], sent))).toEqual({ phase: '引き継ぎを整理中' });
  });

  it('ツールの入力を組み立てている間は、その準備中と出し、呼び出したら操作の行に任せる', () => {
    const s = run([{ type: 'text_delta', text: '書きます' }, { type: 'assistant_text', text: '書きます' }, { type: 'tool_preparing', name: 'Write' }], sent);
    expect(currentActivity(s)).toEqual({ phase: '書き込みの準備中' });
    expect(currentActivity(run([call], s))).toBeUndefined();
    expect(currentActivity(run([call, result], s))).toEqual({ phase: '考え中' });
  });

  it('文字・思考が流れている間と、許可を待っている間は出さない', () => {
    expect(currentActivity(run([{ type: 'text_delta', text: 'あ' }], sent))).toBeUndefined();
    expect(currentActivity(run([{ type: 'thinking' }], sent))).toBeUndefined();
    const asked = run([{ type: 'permission_request', requestId: 'r', toolName: 'Bash', input: {} }], sent);
    expect(currentActivity(asked)).toBeUndefined();
  });

  it('やることリストの進行中の項目を添える', () => {
    const plan = { items: [{ content: '調べる', status: 'completed' as const }, { content: 'テストを直す', status: 'in_progress' as const }], updatedAt: '' };
    expect(currentActivity(run([{ type: 'plan_updated', plan }, { type: 'requesting' }], sent))).toEqual({ phase: '考え中', step: 'テストを直す' });
  });
});

it('許可の確認が取り消されたら、待ちから外す', () => {
  const s = run([{ type: 'permission_request', requestId: 'r', toolName: 'Bash', input: {} }]);
  expect(pendingPermissions(s)).toBe(1);
  expect(pendingPermissions(run([{ type: 'permission_cancelled', requestId: 'r' }], s))).toBe(0);
});

describe('裏で動いている作業', () => {
  const tasks = [{ id: 'b', description: 'テストを動かす', startedAt: 1 }];

  it('返答が終わっても残り、なくなったら消える', () => {
    let s = run([{ type: 'busy', busy: true }, { type: 'background_tasks', tasks }, { type: 'busy', busy: false }]);
    expect(s).toMatchObject({ busy: false, background: tasks });
    s = run([{ type: 'background_tasks', tasks: [] }], s);
    expect(s.background).toBeUndefined();
  });

  it('途中から開いた端末にも出る', () => {
    expect(run([{ type: 'resync', entries: [], background: tasks }]).background).toEqual(tasks);
  });
});

describe('中断', () => {
  it('中断したことを1行で出し、開き直しても残る', () => {
    let state = chatReducer(initialChat, { type: 'local_user', text: '作業して' });
    for (const event of [{ type: 'turn_completed', isError: false, resultText: '' }, { type: 'interrupted' }] as HostThreadEvent[]) {
      state = chatReducer(state, { type: 'event', event });
    }
    expect(state.items.filter((i) => i.kind === 'notice')).toMatchObject([{ text: '中断しました', tone: 'info' }]);
    const entries: LogEntry[] = [{ ts: '', turn: 1, role: 'notice', text: '中断しました' }];
    expect(chatReducer(initialChat, { type: 'history', entries }).items).toMatchObject([{ kind: 'notice', text: '中断しました', tone: 'info' }]);
  });
});
