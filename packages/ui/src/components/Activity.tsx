/**
 * 返答の途中の様子。
 * - ThinkingBlock：思考の要約（考えている間は少しずつ伸び、終わったら「思考（N秒）」として畳む）
 * - ActivityBar：入力欄のすぐ上の1行。いま何をしているか・経過時間・操作の数・やることリスト・待ちの状態
 */
import { Brain, Check, ChevronDown, ChevronRight, Circle, ListTodo, ShieldAlert } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { Plan } from '@iolite/engine';
import type { ChatItem, ChatState } from '../chat-state.ts';
import { permissionTitle, toolHeadline, toolLabel } from '../format.ts';

type ThinkingItem = Extract<ChatItem, { kind: 'thinking' }>;

const secondsText = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}秒` : `${Math.floor(s / 60)}分${s % 60}秒`;
};

/** 1秒ごとに描き直す（経過時間のため。動いているときだけ） */
function useTick(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

export function ThinkingBlock({ item }: { item: ThinkingItem }) {
  const [manual, setManual] = useState<boolean>();
  const open = manual ?? item.streaming;
  const now = useTick(item.streaming);
  const took = (item.endedAt ?? now) - item.startedAt;
  return (
    <div className={`think${item.streaming ? ' live' : ''}`}>
      <button type="button" className="think-head" onClick={() => setManual(!open)} aria-expanded={open}>
        {item.streaming ? <span className="spin" /> : <Brain className="s" />}
        <span>{item.streaming ? '考え中' : '思考'}</span>
        <span className="think-meta">
          {secondsText(took)}
          {item.tokens ? `・約${item.tokens.toLocaleString()}トークン` : ''}
        </span>
        {item.text && (open ? <ChevronDown className="s chev" /> : <ChevronRight className="s chev" />)}
      </button>
      {open && item.text && <div className="think-body">{item.text}</div>}
    </div>
  );
}

interface Todo {
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
  activeForm?: string;
}

/** やることリスト（最後の update_plan のカード。なければ TodoWrite の中身） */
function latestTodos(items: ChatItem[]): Todo[] | undefined {
  const plan = items.findLast((i) => i.kind === 'plan');
  if (plan && plan.kind === 'plan') return plan.plan.items;
  const last = items.findLast((i) => i.kind === 'tool' && i.name === 'TodoWrite');
  if (!last || last.kind !== 'tool') return undefined;
  let input: unknown = last.input;
  if (typeof input === 'string') {
    try {
      input = JSON.parse(input);
    } catch {
      return undefined;
    }
  }
  const todos = (input as { todos?: unknown } | undefined)?.todos;
  if (!Array.isArray(todos)) return undefined;
  return todos.filter(
    (t): t is Todo => typeof t === 'object' && t !== null && typeof (t as Todo).content === 'string',
  );
}

/** いま何をしているか */
function currentActivity(chat: ChatState): { text: string; tone?: 'warn' } {
  const pending = chat.items.find((i) => i.kind === 'permission' && !i.resolved);
  if (pending && pending.kind === 'permission') return { text: `許可待ち：${permissionTitle(pending.toolName)}`, tone: 'warn' };
  const last = chat.items.at(-1);
  if (last?.kind === 'thinking' && last.streaming) return { text: '考え中' };
  const running = chat.items.findLast((i) => i.kind === 'tool' && i.result === undefined && !i.done && !i.isError);
  if (running && running.kind === 'tool') {
    if (running.name === 'Task' || running.name === 'Agent') {
      const d = (running.input as { description?: unknown } | undefined)?.description;
      return { text: `サブエージェントが作業中${typeof d === 'string' ? `：${d}` : ''}` };
    }
    const what = toolHeadline(running.name, running.input);
    return { text: `${toolLabel(running.name)}${what ? `：${what}` : ''}` };
  }
  if (last?.kind === 'assistant' && last.streaming) return { text: '返答を書いています' };
  if (chat.thinking) return { text: '考え中' };
  return { text: '処理中' };
}

/** やることリストのカード（その返答の終わりに残す。終わっても消さない） */
export function TodoCard({ plan }: { plan: Plan }) {
  const done = plan.items.filter((i) => i.status === 'completed').length;
  const all = done === plan.items.length;
  const [open, setOpen] = useState(true);
  return (
    <div className={`plan-card${all ? ' done' : ''}`}>
      <button type="button" className="plan-card-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <ListTodo className="s" />
        <span>やること</span>
        <span className="plan-card-count">
          {done}/{plan.items.length}
          {all ? '・完了' : ''}
        </span>
        {open ? <ChevronDown className="s chev" /> : <ChevronRight className="s chev" />}
      </button>
      {open && <TodoList todos={plan.items} />}
    </div>
  );
}

function TodoList({ todos }: { todos: Todo[] }) {
  return (
    <ul className="activity-todos">
      {todos.map((t, i) => (
        <li key={i} className={t.status}>
          <span className="todo-mark" aria-hidden="true">
            {t.status === 'completed' ? <Check className="s" /> : t.status === 'in_progress' ? <ChevronRight className="s" /> : <Circle className="s" />}
          </span>
          {t.status === 'in_progress' ? (t.activeForm ?? t.content) : t.content}
        </li>
      ))}
    </ul>
  );
}

export function ActivityBar({ chat }: { chat: ChatState }) {
  const now = useTick(chat.busy);
  const [todoOpen, setTodoOpen] = useState(false);
  const activity = currentActivity(chat);
  // 今回の返答（最後の作者の発言より後ろ）の操作の数
  const toolCount = useMemo(() => {
    const start = chat.items.findLastIndex((i) => i.kind === 'user');
    return chat.items.slice(start + 1).filter((i) => i.kind === 'tool').length;
  }, [chat.items]);
  const todos = useMemo(() => latestTodos(chat.items), [chat.items]);
  if (!chat.busy) return null;
  const done = todos?.filter((t) => t.status === 'completed').length ?? 0;
  const current = todos?.find((t) => t.status === 'in_progress');
  return (
    <div className="activity" role="status" aria-live="polite">
      <div className="activity-row">
        {activity.tone === 'warn' ? <ShieldAlert className="s warn-icon" /> : <span className="spin" />}
        <span className={`activity-text${activity.tone === 'warn' ? ' warn' : ''}`}>{activity.text}</span>
        <span className="spacer" />
        {todos && todos.length > 0 && (
          <button type="button" className="activity-todo" onClick={() => setTodoOpen((o) => !o)} aria-expanded={todoOpen}>
            <ListTodo className="s" />
            やること {done}/{todos.length}
            {current ? `：${current.activeForm ?? current.content}` : ''}
          </button>
        )}
        <span className="activity-meta">
          {chat.turnStartedAt ? secondsText(now - chat.turnStartedAt) : ''}
          {toolCount ? `・操作 ${toolCount}` : ''}
        </span>
      </div>
      {todoOpen && todos && <TodoList todos={todos} />}
    </div>
  );
}
