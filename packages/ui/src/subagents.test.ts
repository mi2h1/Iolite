import type { HostThreadEvent, SubagentUpdate } from '@iolite/engine';
import { describe, expect, it } from 'vitest';
import { chatReducer, type ChatState, initialChat } from './chat-state.ts';

const run = (events: HostThreadEvent[], from: ChatState = initialChat) =>
  events.reduce((s, event) => chatReducer(s, { type: 'event', event }), from);
const sub = (update: SubagentUpdate, id = 'a1'): HostThreadEvent => ({ type: 'subagent', id, update });
const started = sub({ kind: 'started', taskId: 't1', title: '調べもの', prompt: '調べて' });
const listed: HostThreadEvent = { type: 'background_tasks', tasks: [{ id: 't1', description: '調べもの', kind: 'agent' }] };

describe('サブエージェントの様子', () => {
  it('会話には混ぜず、任せた作業ごとに組み立てる', () => {
    const s = run([
      listed,
      started,
      sub({ kind: 'thinking' }),
      sub({ kind: 'tool_call', toolUseId: 'b', name: 'Read', input: { file_path: 'a' } }),
      sub({ kind: 'progress', step: 'a を読む', tools: 1, tokens: 10 }),
      sub({ kind: 'tool_result', toolUseId: 'b', content: '中身', isError: false }),
      sub({ kind: 'text', text: '報告' }),
    ]);
    expect(s.items).toEqual([]);
    expect(s.subagents).toHaveLength(1);
    expect(s.subagents![0]).toMatchObject({ title: '調べもの', prompt: '調べて', status: 'running', background: true, step: 'a を読む', tools: 1, tokens: 10 });
    expect(s.subagents![0]!.items).toMatchObject([{ kind: 'tool', name: 'Read', result: '中身' }, { kind: 'text', text: '報告' }]);
    expect(run([sub({ kind: 'finished', status: 'completed' }), { type: 'background_tasks', tasks: [] }], s).subagents![0]!.status).toBe('completed');
  });

  it('裏に回ったものは返答が終わっても続き、セッションごと止まったら停止にする', () => {
    let s = run([{ type: 'busy', busy: true }, listed, started, sub({ kind: 'tool_call', toolUseId: 'b', name: 'Bash', input: {} }), { type: 'busy', busy: false }]);
    expect(s.subagents![0]!.status).toBe('running');
    s = run([{ type: 'background_tasks', tasks: [] }], s);
    expect(s.subagents![0]).toMatchObject({ status: 'stopped', items: [{ done: true }] });
  });

  it('待つ形で任せたものは、返答を止めたら停止にする', () => {
    const s = run([{ type: 'busy', busy: true }, started, { type: 'busy', busy: false }]);
    expect(s.subagents![0]!.status).toBe('stopped');
  });

  it('続きを頼まれたら、同じサブエージェントの下に続ける', () => {
    const s = run([
      listed,
      started,
      sub({ kind: 'finished', status: 'completed' }),
      { type: 'background_tasks', tasks: [] },
      listed,
      sub({ kind: 'started', taskId: 't1', title: '調べもの', prompt: '文字数も' }, 'm1'),
      sub({ kind: 'text', text: '3文字' }),
    ]);
    expect(s.subagents).toHaveLength(1);
    expect(s.subagents![0]).toMatchObject({ prompt: '調べて', status: 'running', items: [{ kind: 'prompt', text: '文字数も' }, { kind: 'text', text: '3文字' }] });
    expect(run([sub({ kind: 'finished', status: 'completed' }, 'm1')], s).subagents![0]!.status).toBe('completed');
  });

  it('待つ形で任せたものの報告は、操作の結果から足す', () => {
    const content = '前置き\n[Subagent hand-back] The report follows:\n  報告です\n    字下げ\nagentId: x\n<usage>1</usage>';
    const s = run([started, sub({ kind: 'finished', status: 'completed' }), { type: 'tool_result', toolUseId: 'a1', content, isError: false }]);
    expect(s.subagents![0]!.items).toMatchObject([{ kind: 'text', text: '報告です\n  字下げ' }]);
  });

  it('裏のコマンドの終わりの知らせでは、項目を作らない', () => {
    expect(run([sub({ kind: 'finished', status: 'completed' }), sub({ kind: 'progress', tools: 1 })]).subagents).toEqual([]);
  });
});
