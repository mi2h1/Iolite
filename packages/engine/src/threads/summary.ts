/**
 * スレッドの要約（summary.md）の書式。
 * どのエージェントが書いても同じ形になるように、決まった見出しにそろえる（引継書 5.4）。
 *
 * ```
 * 今やっていること（1行。一覧画面に出す）
 *
 * ## 目的
 * ...
 * ## 決定事項
 * ...
 * ```
 */

export const SUMMARY_SECTIONS = ['目的', '決定事項', '進捗', '次にやること', '未解決'] as const;
export type SummarySection = (typeof SUMMARY_SECTIONS)[number];

/** 要約の上限（文字数）の既定値 */
export const DEFAULT_SUMMARY_LIMIT = 3000;

export interface Summary {
  /** 今やっていること（1行） */
  now: string;
  sections: Record<SummarySection, string>;
}

/** 部分的な更新。書かれていない項目は今のまま残す */
export interface SummaryUpdate {
  now?: string;
  sections?: Partial<Record<SummarySection, string>>;
}

export function emptySummary(): Summary {
  return {
    now: '',
    sections: Object.fromEntries(SUMMARY_SECTIONS.map((s) => [s, ''])) as Record<SummarySection, string>,
  };
}

const isSection = (name: string): name is SummarySection =>
  (SUMMARY_SECTIONS as readonly string[]).includes(name);

/** summary.md を読む。知らない見出しの中身は捨てる */
export function parseSummary(markdown: string): Summary {
  const summary = emptySummary();
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  let current: SummarySection | undefined;
  let buffer: string[] = [];
  let seenHeading = false;

  const flush = () => {
    if (current) summary.sections[current] = buffer.join('\n').trim();
    buffer = [];
  };

  for (const line of lines) {
    const heading = /^##\s+(.+?)\s*$/.exec(line);
    if (heading) {
      flush();
      seenHeading = true;
      const name = heading[1] ?? '';
      current = isSection(name) ? name : undefined;
      continue;
    }
    if (!seenHeading) {
      if (!summary.now && line.trim()) summary.now = line.trim();
      continue;
    }
    buffer.push(line);
  }
  flush();
  return summary;
}

export function renderSummary(summary: Summary): string {
  const parts = [summary.now.trim() || '（未設定）', ''];
  for (const name of SUMMARY_SECTIONS) {
    parts.push(`## ${name}`, summary.sections[name].trim() || '（なし）', '');
  }
  return parts.join('\n');
}

/** 変わった項目だけを差し替える */
export function mergeSummary(current: Summary, update: SummaryUpdate): Summary {
  const next: Summary = { now: current.now, sections: { ...current.sections } };
  if (update.now !== undefined) next.now = update.now.trim();
  for (const name of SUMMARY_SECTIONS) {
    const value = update.sections?.[name];
    if (value !== undefined) next.sections[name] = value.trim();
  }
  return next;
}

/** 書式の問題点を日本語で返す（問題がなければ空） */
export function validateSummary(summary: Summary, limit = DEFAULT_SUMMARY_LIMIT): string[] {
  const problems: string[] = [];
  if (!summary.now.trim()) problems.push('「今やっていること」（1行目）が空です');
  if (/\n/.test(summary.now)) problems.push('「今やっていること」は1行にしてください');
  const length = [...renderSummary(summary)].length;
  if (length > limit) {
    problems.push(`要約が長すぎます（${length}字 / 上限 ${limit}字）。古い進捗や決着した項目を削ってください`);
  }
  return problems;
}
