import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_SUMMARY_LIMIT,
  emptySummary,
  formatLog,
  lastTurns,
  mergeSummary,
  parseLog,
  parseSummary,
  applyPlanUpdate,
  formatPlan,
  parsePlan,
  type Plan,
  type PlanUpdate,
  redactText,
  renderSummary,
  type SummarySection,
  turnRange,
  validateSummary,
} from '@iolite/engine';

/** MCP サーバーが動く文脈（エンジンが環境変数で渡す） */
export interface ToolContext {
  /** スレッドのフォルダ（state worktree の .iolite/threads/<id>） */
  threadDir: string;
  summaryLimit: number;
  /** 伏せ字にする値（.env から集めたもの） */
  knownSecrets: readonly string[];
}

export interface ToolResult {
  text: string;
  isError: boolean;
}

export interface HandoverInput {
  now?: string;
  purpose?: string;
  decisions?: string;
  progress?: string;
  next?: string;
  open?: string;
}

const FIELD_TO_SECTION: Record<Exclude<keyof HandoverInput, 'now'>, SummarySection> = {
  purpose: '目的',
  decisions: '決定事項',
  progress: '進捗',
  next: '次にやること',
  open: '未解決',
};

async function readText(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}

/** write_handover：要約の変わった項目だけを差し替えて保存する */
export async function writeHandover(ctx: ToolContext, input: HandoverInput): Promise<ToolResult> {
  const file = path.join(ctx.threadDir, 'summary.md');
  const existing = await readText(file);
  const current = existing === undefined ? emptySummary() : parseSummary(existing);
  const sections: Partial<Record<SummarySection, string>> = {};
  for (const [field, section] of Object.entries(FIELD_TO_SECTION) as [keyof typeof FIELD_TO_SECTION, SummarySection][]) {
    const value = input[field];
    if (value !== undefined) sections[section] = value;
  }
  const next = mergeSummary(current, { now: input.now, sections });
  const problems = validateSummary(next, ctx.summaryLimit);
  if (problems.length > 0) {
    return { isError: true, text: `保存しませんでした。直してもう一度呼んでください：\n- ${problems.join('\n- ')}` };
  }
  const { text, count } = redactText(renderSummary(next), ctx.knownSecrets);
  await writeFile(file, text, 'utf8');
  const note = count > 0 ? `（秘密情報らしき ${count} 箇所を伏せ字にしました）` : '';
  return { isError: false, text: `要約を保存しました（${[...text].length}字 / 上限 ${ctx.summaryLimit}字）${note}` };
}

/** update_plan：やることリストを立てる・進める（スレッドのフォルダの plan.json に保存する） */
export async function updatePlan(ctx: ToolContext, input: PlanUpdate): Promise<ToolResult> {
  const file = path.join(ctx.threadDir, 'plan.json');
  const raw = await readText(file);
  let current: Plan | undefined;
  try {
    current = raw ? parsePlan(JSON.parse(raw)) : undefined;
  } catch {
    current = undefined;
  }
  // 秘密情報が手順に入らないよう、伏せ字にしてから当てる
  const safe: PlanUpdate = input.items
    ? { ...input, items: input.items.map((i) => ({ ...i, content: redactText(i.content, ctx.knownSecrets).text })) }
    : input;
  const next = applyPlanUpdate(current, safe, new Date().toISOString());
  if ('error' in next) return { isError: true, text: `更新しませんでした：${next.error}` };
  await writeFile(file, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  const done = next.items.filter((i) => i.status === 'completed').length;
  return { isError: false, text: `やることリストを更新しました（${done}/${next.items.length}）\n${formatPlan(next)}` };
}

export interface ReadLogInput {
  /** 直近の何往復を読むか */
  last?: number;
  from?: number;
  to?: number;
}

/** read_thread_log：このスレッドの過去ログを範囲指定で読む */
export async function readThreadLog(ctx: ToolContext, input: ReadLogInput): Promise<ToolResult> {
  const entries = parseLog((await readText(path.join(ctx.threadDir, 'log.jsonl'))) ?? '');
  if (entries.length === 0) return { isError: false, text: 'ログはまだありません' };
  const maxTurn = Math.max(...entries.map((e) => e.turn));
  let picked;
  if (input.from !== undefined || input.to !== undefined) {
    picked = turnRange(entries, input.from ?? 1, input.to ?? maxTurn);
  } else {
    picked = lastTurns(entries, input.last ?? 5);
  }
  if (picked.length === 0) return { isError: false, text: `その範囲のログはありません（往復は 1〜${maxTurn}）` };
  return { isError: false, text: `（全 ${maxTurn} 往復）\n${formatLog(picked)}` };
}

export function contextFromEnv(env: NodeJS.ProcessEnv): ToolContext {
  const threadDir = env['IOLITE_THREAD_DIR'];
  if (!threadDir) throw new Error('IOLITE_THREAD_DIR が指定されていません');
  const limit = Number(env['IOLITE_SUMMARY_LIMIT']);
  return {
    threadDir,
    summaryLimit: Number.isFinite(limit) && limit > 0 ? limit : DEFAULT_SUMMARY_LIMIT,
    knownSecrets: [],
  };
}
