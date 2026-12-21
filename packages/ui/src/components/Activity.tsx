/**
 * 返答の途中の様子。
 * - ThinkingBlock：思考の要約（考えている間は少しずつ伸び、終わったら「思考（N秒）」として畳む）
 * - TodoCard：やることリスト（update_plan）のカード。その返答の終わりに残す
 */
import { Brain, Check, ChevronDown, ChevronRight, Circle, ListTodo } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Plan } from '@iolite/engine';
import type { ChatItem } from '../chat-state.ts';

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
