/** Claude からの質問（AskUserQuestion）の読み取りと、答えの組み立て */

export const QUESTION_TOOL = 'AskUserQuestion';

export interface QuestionOption {
  /** Claude に返す文字（元のまま） */
  label: string;
  /** 画面に出す文字（「(Recommended)」は除いて recommended にする） */
  text: string;
  recommended: boolean;
  description?: string;
  preview?: string;
}

export interface Question {
  question: string;
  header?: string;
  multiSelect: boolean;
  options: QuestionOption[];
}

/** 1つの質問に選んだもの。other は自由入力（選んでいなければ undefined） */
export interface Choice {
  labels: readonly string[];
  other?: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const text = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const RECOMMENDED = /\s*[(（](?:Recommended|推奨|おすすめ)[)）]\s*$/i;

export const plainLabel = (label: string): string => label.replace(RECOMMENDED, '') || label;

/** 質問の一覧。形が違って読めなければ undefined */
export function readQuestions(input: unknown): Question[] | undefined {
  if (!isObj(input) || !Array.isArray(input.questions)) return undefined;
  const out: Question[] = [];
  for (const q of input.questions as unknown[]) {
    const question = isObj(q) ? text(q.question) : undefined;
    if (!isObj(q) || !question) return undefined;
    const options = (Array.isArray(q.options) ? (q.options as unknown[]) : []).flatMap((o): QuestionOption[] => {
      const label = isObj(o) ? text(o.label) : undefined;
      if (!isObj(o) || !label) return [];
      return [
        { label, text: plainLabel(label), recommended: RECOMMENDED.test(label), description: text(o.description), preview: text(o.preview) },
      ];
    });
    out.push({ question, header: text(q.header), multiSelect: q.multiSelect === true, options });
  }
  return out.length > 0 ? out : undefined;
}

/** 選択肢を押したとき。単一選択は入れ替え、複数選択は付け外し */
export function pick(q: Question, choice: Choice | undefined, label: string): Choice {
  if (!q.multiSelect) return { labels: [label] };
  const labels = choice?.labels ?? [];
  // 選んだ順ではなく、選択肢の並びの順にそろえる
  const next = labels.includes(label) ? labels.filter((l) => l !== label) : [...labels, label];
  return { ...choice, labels: q.options.map((o) => o.label).filter((l) => next.includes(l)) };
}

/** 自由入力。undefined でやめる。単一選択では、選んでいた選択肢を外す */
export function writeOther(q: Question, choice: Choice | undefined, other: string | undefined): Choice {
  return { labels: q.multiSelect || other === undefined ? (choice?.labels ?? []) : [], other };
}

/** Claude に返す答え（質問の文 → 答え）。まだ答えていない質問があれば undefined */
export function toAnswers(questions: readonly Question[], choices: readonly (Choice | undefined)[]): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const [i, q] of questions.entries()) {
    const c = choices[i];
    const other = c?.other?.trim();
    // 「その他」を選んだのに空なら、まだ答えていない
    if (c?.other !== undefined && !other) return undefined;
    const answer = [...(c?.labels ?? []), ...(other ? [other] : [])].join(', ');
    if (!answer) return undefined;
    out[q.question] = answer;
  }
  return out;
}
