/** サブエージェントに任せた作業の様子（右のパネルに出す）。届いた知らせから組み立てる（純粋な関数） */
import type { BackgroundTask, SubagentUpdate } from '@iolite/engine';
import type { ChatItem } from './chat-state.ts';

export type SubagentItem = Extract<ChatItem, { kind: 'tool' }> | { kind: 'text' | 'prompt'; id: string; text: string };

export interface SubagentRun {
  /** 始めた操作（Agent）の ID */
  id: string;
  taskId?: string;
  /** 続きを頼んだ操作（SendMessage）の ID。始まりと終わりの知らせはこちらの ID で、中身は元の ID で届く */
  resumedBy?: string[];
  title: string;
  prompt?: string;
  status: 'running' | 'completed' | 'failed' | 'stopped';
  startedAt: number;
  endedAt?: number;
  /** いましていること（エージェントが付けた一言） */
  step?: string;
  tools?: number;
  tokens?: number;
  /** 考え中（次の操作や文章が届くまで） */
  thinking?: boolean;
  /** 返答が終わっても続く（裏の作業の一覧に載った） */
  background?: boolean;
  items: SubagentItem[];
}

/** 残しておく数（古いものから捨てる） */
export const MAX_RUNS = 20;
export const MAX_RUN_ITEMS = 500;

function addText(run: SubagentRun, kind: 'text' | 'prompt', text: string): SubagentRun {
  const n = run.items.reduce((max, i) => (i.kind === 'tool' ? max : Math.max(max, Number(i.id.slice(1)))), 0) + 1;
  return { ...run, thinking: undefined, items: [...run.items, { kind, id: `t${n}`, text }].slice(-MAX_RUN_ITEMS) };
}

const end = (run: SubagentRun, status: SubagentRun['status'], now: number): SubagentRun => ({
  ...run,
  status,
  endedAt: now,
  step: undefined,
  thinking: undefined,
  items: run.items.map((i) => (i.kind === 'tool' && i.result === undefined ? { ...i, done: true } : i)),
});

function apply(run: SubagentRun, u: SubagentUpdate, now: number): SubagentRun {
  switch (u.kind) {
    case 'started':
      return { ...run, taskId: u.taskId, title: u.title || run.title, prompt: u.prompt ?? run.prompt, status: 'running', endedAt: undefined };
    case 'progress':
      return { ...run, step: u.step ?? run.step, tools: u.tools ?? run.tools, tokens: u.tokens ?? run.tokens };
    case 'thinking':
      return { ...run, thinking: true };
    case 'text':
      return addText(run, 'text', u.text);
    case 'tool_call':
      return {
        ...run,
        thinking: undefined,
        items: [...run.items, { kind: 'tool' as const, id: u.toolUseId, name: u.name, input: u.input }].slice(-MAX_RUN_ITEMS),
      };
    case 'tool_result':
      return {
        ...run,
        items: run.items.map((i) =>
          i.kind === 'tool' && i.id === u.toolUseId ? { ...i, result: u.content, isError: u.isError, ...(u.images ? { images: u.images } : {}) } : i,
        ),
      };
    case 'finished':
      return end(run, u.status, now);
  }
}

export function updateSubagent(runs: readonly SubagentRun[], id: string, u: SubagentUpdate, now = Date.now()): SubagentRun[] {
  const known = runs.find((r) => r.id === id || r.resumedBy?.includes(id));
  if (known) return runs.map((r) => (r === known ? apply(r, u, now) : r));
  // 終わったサブエージェントに続きを頼んだ：同じものとして、下に続ける
  const resumed = u.kind === 'started' ? runs.find((r) => r.taskId === u.taskId) : undefined;
  if (resumed && u.kind === 'started') {
    const next: SubagentRun = { ...resumed, status: 'running', endedAt: undefined, background: undefined, resumedBy: [...(resumed.resumedBy ?? []), id] };
    return runs.map((r) => (r === resumed ? (u.prompt ? addText(next, 'prompt', u.prompt) : next) : r));
  }
  // 終わりや進み具合だけが届いたものは、サブエージェントとは限らない（裏のコマンドも同じ知らせを使う）
  if (u.kind === 'finished' || u.kind === 'progress') return [...runs];
  return [...runs, apply({ id, title: 'サブエージェント', status: 'running', startedAt: now, items: [] }, u, now)].slice(-MAX_RUNS);
}

/** 裏の作業の一覧が変わった：一覧から消えたものは、終わりの知らせがなくても終わりにする（セッションごと止まったときなど） */
export function syncBackground(runs: readonly SubagentRun[], tasks: readonly BackgroundTask[], now = Date.now()): SubagentRun[] {
  const ids = new Set(tasks.map((t) => t.id));
  return runs.map((r) => {
    if (r.status !== 'running' || !r.taskId) return r;
    if (ids.has(r.taskId)) return r.background ? r : { ...r, background: true };
    return r.background ? end(r, 'stopped', now) : r;
  });
}

/** 結果の前後に付く、エージェント向けの説明・字下げ・控え（ID・使用量）を除いて、報告だけにする */
function reportText(content: string): string {
  const body = content.replace(/(?:^|\n)(?:agentId: |<usage>)[\s\S]*$/, '');
  const head = /^\[Subagent hand-back\].*(?:\n|$)/m.exec(body);
  return (head ? body.slice(head.index + head[0].length).replace(/^ {2}/gm, '') : body).trim();
}

/** 待つ形で任せたものは、最後の報告が本人の操作（Agent）の結果として届く */
export function addReport(runs: readonly SubagentRun[], toolUseId: string, content: string): SubagentRun[] {
  const text = reportText(content);
  return runs.map((r) => (r.id === toolUseId && !r.background && text && r.items.at(-1)?.kind !== 'text' ? addText(r, 'text', text) : r));
}

/** 返答が終わった：裏に回っていないものは、返答と一緒に終わっている */
export const endForeground = (runs: readonly SubagentRun[], now = Date.now()): SubagentRun[] =>
  runs.map((r) => (r.status === 'running' && !r.background ? end(r, 'stopped', now) : r));
