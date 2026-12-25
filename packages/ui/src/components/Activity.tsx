/**
 * 返答の途中の様子。
 * - ThinkingBlock：思考の要約（ふだんは畳んでおき、押すと開く。考えている間も中身は少しずつ伸びる）
 * - ActivityLine：いましていること（会話の末尾。ほかに動く印がないときだけ）
 * - BackgroundLines：返答が終わったあとも裏で動いている作業（会話の末尾）
 * - TodoCard：やることリスト（update_plan）のカード。その返答の終わりに残す
 */
import { Brain, Check, ChevronDown, ChevronRight, Circle, ListTodo } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { BackgroundTask, Plan } from '@iolite/engine';
import type { Activity, ChatItem } from '../chat-state.ts';
import type { SubagentRun } from '../subagents.ts';

type ThinkingItem = Extract<ChatItem, { kind: 'thinking' }>;

export const secondsText = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}秒` : `${Math.floor(s / 60)}分${s % 60}秒`;
};

/** 1秒ごとに描き直す（経過時間のため。動いているときだけ） */
export function useTick(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

export function ThinkingBlock({ item }: { item: ThinkingItem }) {
  // 自分で開かない限り閉じておく（考えている間も勝手には開かない）
  const [open, setOpen] = useState(false);
  const now = useTick(item.streaming);
  const took = (item.endedAt ?? now) - item.startedAt;
  return (
    <div className={`think${item.streaming ? ' live' : ''}`}>
      <button type="button" className="think-head" onClick={() => setOpen(!open)} aria-expanded={open}>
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

export function ActivityLine({ activity, startedAt }: { activity: Activity; startedAt?: number }) {
  const now = useTick(startedAt !== undefined);
  const meta = [
    ...(activity.step ? [activity.phase] : []),
    ...(startedAt !== undefined ? [secondsText(now - startedAt)] : []),
  ].join('・');
  return (
    <div className="activity-line">
      <span className="spin" />
      <span className="activity-now">{activity.step ?? activity.phase}</span>
      <span className="think-meta">{meta}</span>
    </div>
  );
}

/** サブエージェントに任せたものと、裏で動くコマンドなどを、別の行に出す */
export function BackgroundLines({
  tasks,
  runs,
  onOpenSubagent,
}: {
  tasks: readonly BackgroundTask[];
  runs?: readonly SubagentRun[];
  /** 押したら右のパネルで中身を見る（id はサブエージェントの作業の ID） */
  onOpenSubagent?(id: string): void;
}) {
  const agents = tasks.filter((t) => t.kind === 'agent');
  const others = tasks.filter((t) => t.kind !== 'agent');
  const run = runs?.find((r) => r.taskId === agents[0]?.id);
  return (
    <>
      <BackgroundLine
        label="サブエージェントに依頼中"
        tasks={agents}
        step={run?.step}
        onOpen={run && onOpenSubagent ? () => onOpenSubagent(run.id) : undefined}
      />
      <BackgroundLine label="バックグラウンドで実行中" tasks={others} />
    </>
  );
}

function BackgroundLine({ label, tasks, step, onOpen }: { label: string; tasks: readonly BackgroundTask[]; step?: string; onOpen?(): void }) {
  const now = useTick(tasks.length > 0);
  const first = tasks[0];
  if (!first) return null;
  const meta = [
    ...(tasks.length > 1 ? [`ほか ${tasks.length - 1} 件`] : []),
    ...(first.startedAt === undefined ? [] : [secondsText(now - first.startedAt)]),
  ].join('・');
  return (
    <div className="activity-line" title={tasks.map((t) => t.description).join('\n')}>
      <span className="spin" />
      <span className="activity-label">{label}</span>
      <span className="activity-now">{first.description}</span>
      <span className="think-meta">{meta}</span>
      {step && step !== first.description && <span className="activity-now think-meta activity-step">{step}</span>}
      {onOpen && (
        <button type="button" className="activity-open" onClick={onOpen}>
          中身を見る
          <ChevronRight className="s" />
        </button>
      )}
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
