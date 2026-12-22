/**
 * 記憶の3段階のうち、スレッドをまたぐ2つ（共通ルール・プロジェクトの決まりごと）と、資料。
 * - 共通ルール：iolite-home の rules.md。全プロジェクトの全スレッドに毎回渡す
 * - プロジェクトの決まりごと：iolite/state の rules.md。そのプロジェクトの全スレッドに毎回渡す
 * - 資料：iolite/state の project.md（取り込んだメモリーなど）。見出しだけ渡し、中身は必要なときに読む
 * 決まりはエージェントが勝手に増やさない。提案を作者が OK したときと、作者が画面で直したときだけ変わる
 */
import { randomBytes } from 'node:crypto';

export type RuleScope = 'common' | 'project';

/** 毎回渡すので短く保つ（文字数） */
export const RULE_LIMITS: Record<RuleScope, number> = { common: 1000, project: 1500 };

export const RULE_LABELS: Record<RuleScope, string> = { common: '共通ルール', project: 'プロジェクトの決まりごと' };

export interface Rules {
  common?: string;
  project?: string;
}

/** エージェントからの、決まりの追加・置き換えの提案 */
export interface RuleProposal {
  id: string;
  scope: RuleScope;
  /** 足す文（1つの決まり） */
  rule: string;
  /** 置き換える、いまの決まりの行 */
  replaces?: string;
  reason?: string;
  /** 提案したスレッド */
  threadId: string;
  at: string;
}

const length = (s: string) => [...s].length;
/** 箇条書きの印を外して1行にする */
const bare = (line: string) => line.replace(/^\s*[-*・]\s*/, '').trim();

/** 決まりを1つ足す（replaces があれば、その行を置き換える） */
export function applyRule(current: string | undefined, change: { rule: string; replaces?: string }): string {
  const line = `- ${bare(change.rule.replace(/\s*\r?\n\s*/g, ' '))}`;
  const text = current?.trimEnd() ?? '';
  if (change.replaces?.trim()) {
    const lines = text.split(/\r?\n/);
    const at = lines.findIndex((l) => bare(l) === bare(change.replaces!));
    if (at < 0) throw new Error('置き換える決まりが見つかりません。いまの決まりの1行を、そのまま replaces に渡してください');
    lines[at] = line;
    return `${lines.join('\n')}\n`;
  }
  if (text.split(/\r?\n/).some((l) => bare(l) === bare(line))) throw new Error('同じ決まりがもうあります');
  return `${text ? `${text}\n` : ''}${line}\n`;
}

/** 長すぎれば理由を返す */
export function ruleLimitProblem(scope: RuleScope, text: string): string | undefined {
  const n = length(text.trim());
  const limit = RULE_LIMITS[scope];
  return n > limit ? `${RULE_LABELS[scope]}が長くなりすぎます（${n}字 / 上限 ${limit}字）` : undefined;
}

export function newProposal(input: Omit<RuleProposal, 'id' | 'at'>): RuleProposal {
  return { ...input, id: `r-${randomBytes(4).toString('hex')}`, at: new Date().toISOString() };
}

/** 保存されている提案を読む（形の合わないものは捨てる） */
export function parseProposals(value: unknown): RuleProposal[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is RuleProposal => {
    if (typeof v !== 'object' || v === null) return false;
    const p = v as Partial<RuleProposal>;
    return (
      typeof p.id === 'string' &&
      (p.scope === 'common' || p.scope === 'project') &&
      typeof p.rule === 'string' &&
      typeof p.threadId === 'string' &&
      typeof p.at === 'string'
    );
  });
}

/** 引き継ぎに入れる、決まりの文（どちらもなければ空） */
export function rulesSection(rules: Rules): string {
  const out: string[] = [];
  if (rules.common?.trim()) out.push('## 共通ルール（作者が決めたもの。どのプロジェクトでも守る）', '', rules.common.trim(), '');
  if (rules.project?.trim()) out.push('## プロジェクトの決まりごと（作者が決めたもの）', '', rules.project.trim(), '');
  if (out.length > 0) {
    out.push('食い違うときは、プロジェクトの決まりごとを優先する。ただし、安全に関わる共通ルールは必ず守る。');
  }
  return out.join('\n').trim();
}

// ---------- 資料 ----------

export interface NoteSection {
  title: string;
  body: string;
}

/** 資料を見出し（## と ###）ごとに分ける */
export function noteSections(notes: string): NoteSection[] {
  const sections: NoteSection[] = [];
  let title = '';
  let body: string[] = [];
  let fence = false;
  const push = () => {
    const text = body.join('\n').trim();
    if (text) sections.push({ title: title || '（見出しなし）', body: text });
  };
  for (const line of notes.replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/)) {
    if (/^\s*```/.test(line)) fence = !fence;
    const m = fence ? null : /^#{1,3}\s+(.+)$/.exec(line);
    if (m) {
      push();
      title = m[1]!.trim();
      body = [];
    } else body.push(line);
  }
  push();
  return sections;
}

/** この長さまでの資料は、そのまま渡す（見出しだけにしても得がない） */
const INLINE_NOTES = 1500;

/** 引き継ぎに入れる資料の文：短ければ全部、長ければ見出しと書き出しだけ */
export function notesSection(notes: string | undefined): string {
  const text = notes?.replace(/<!--[\s\S]*?-->/g, '').trim();
  if (!text) return '';
  if (length(text) <= INLINE_NOTES) return `## 資料\n\n${text.replace(/^(#{1,3}) /gm, '$1## ').trim()}`;
  const rows = noteSections(text).map((s) => {
    const lead = bare(s.body.split(/\r?\n/).find((l) => l.trim())?.replace(/[*`]/g, '') ?? '');
    return `- ${s.title}（${length(s.body)}字）：${length(lead) > 50 ? `${[...lead].slice(0, 50).join('')}…` : lead}`;
  });
  return [
    '## 資料（見出しだけ。中身は渡していない）',
    '',
    '関わる作業をするときは、推測せずに `read_project_notes`（iolite）で該当の見出しを読む。過去のメモなので、いまのコードと食い違えばコードを正とする。',
    '',
    ...rows,
  ].join('\n');
}

/** 見出しか文字で資料を探して読む */
export function readNotes(notes: string | undefined, query: string): string {
  const sections = notes ? noteSections(notes) : [];
  if (sections.length === 0) return '資料はありません';
  const q = query.trim().toLowerCase();
  const exact = sections.filter((s) => s.title.toLowerCase() === q);
  const titled = exact.length ? exact : sections.filter((s) => s.title.toLowerCase().includes(q));
  const found = titled.length ? titled : sections.filter((s) => s.body.toLowerCase().includes(q));
  if (found.length === 0) return `「${query}」は見つかりませんでした。見出し：${sections.map((s) => s.title).join('、')}`;
  const shown = found.slice(0, 3);
  const rest = found.slice(3).map((s) => s.title);
  return [
    ...shown.map((s) => `# ${s.title}\n\n${s.body}`),
    ...(rest.length ? [`（ほかに当てはまる見出し：${rest.join('、')}）`] : []),
  ].join('\n\n');
}
