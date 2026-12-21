/**
 * スレッドのやることリスト（plan.json）。Claude が MCP の道具 update_plan で立て、進むたびに更新する。
 * 画面では作業中の1行と、返答の終わりのカードに出す。終わっても消さない（あとから見返せるように）。
 */

export type PlanStatus = 'pending' | 'in_progress' | 'completed';

export interface PlanItem {
  content: string;
  status: PlanStatus;
}

export interface Plan {
  items: PlanItem[];
  updatedAt: string;
}

export interface PlanUpdate {
  /** 手順の全体（渡すと置き換える。新しい作業を始めるとき） */
  items?: { content: string; status?: PlanStatus }[];
  /** 進行中の手順を完了にして、次の手順を進行中にする */
  advance?: boolean;
  /** この番号（1から）の手順を完了にする */
  done?: number[];
  /** この番号（1から）の手順を進行中にする */
  start?: number;
}

const STATUSES: readonly PlanStatus[] = ['pending', 'in_progress', 'completed'];

/** 外から来た plan.json を確かめる（形が違えば undefined） */
export function parsePlan(value: unknown): Plan | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const v = value as { items?: unknown; updatedAt?: unknown };
  if (!Array.isArray(v.items)) return undefined;
  const items = v.items.flatMap((i): PlanItem[] => {
    if (typeof i !== 'object' || i === null) return [];
    const o = i as { content?: unknown; status?: unknown };
    if (typeof o.content !== 'string' || !o.content.trim()) return [];
    const status = STATUSES.find((s) => s === o.status) ?? 'pending';
    return [{ content: o.content, status }];
  });
  return { items, updatedAt: typeof v.updatedAt === 'string' ? v.updatedAt : '' };
}

/** 更新を当てる。問題があれば理由を返す */
export function applyPlanUpdate(current: Plan | undefined, update: PlanUpdate, now: string): Plan | { error: string } {
  let items: PlanItem[] = current?.items.map((i) => ({ ...i })) ?? [];
  if (update.items) {
    items = update.items
      .map((i) => ({ content: i.content.trim(), status: i.status ?? 'pending' }))
      .filter((i) => i.content);
    if (items.length === 0) return { error: '手順が空です' };
    if (items.length > 30) return { error: '手順は 30 個までにしてください' };
    // 進行中がなければ、最初の未着手を進行中にする
    if (!items.some((i) => i.status === 'in_progress')) {
      const first = items.find((i) => i.status === 'pending');
      if (first) first.status = 'in_progress';
    }
  }
  if (items.length === 0) return { error: 'まだ手順がありません。先に items で手順を立ててください' };
  const at = (n: number) => {
    const item = items[n - 1];
    if (!item) throw new Error(`手順 ${n} はありません（1〜${items.length}）`);
    return item;
  };
  try {
    for (const n of update.done ?? []) at(n).status = 'completed';
    if (update.advance) {
      const current = items.findIndex((i) => i.status === 'in_progress');
      if (current >= 0) items[current]!.status = 'completed';
      const next = items.find((i) => i.status === 'pending');
      if (next) next.status = 'in_progress';
    }
    if (update.start !== undefined) {
      for (const i of items) if (i.status === 'in_progress') i.status = 'pending';
      at(update.start).status = 'in_progress';
    }
  } catch (err) {
    return { error: (err as Error).message };
  }
  return { items, updatedAt: now };
}

/** 人と AI が読む形（再開パケット・道具の返事） */
export function formatPlan(plan: Plan): string {
  const mark = { completed: '[x]', in_progress: '[>]', pending: '[ ]' } as const;
  return plan.items.map((i, n) => `${n + 1}. ${mark[i.status]} ${i.content}`).join('\n');
}
