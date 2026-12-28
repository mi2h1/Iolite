/**
 * スレッドの会話ログ（log.jsonl）の形式と整形。
 * 1行が1件。turn は「作者の発言1つ＋エージェントの返答」をひとまとまりとした通し番号。
 */

export type LogEntry =
  | { ts: string; turn: number; role: 'user'; text: string; attachments?: string[] }
  | { ts: string; turn: number; role: 'assistant'; text: string }
  | { ts: string; turn: number; role: 'tool'; name: string; input: string; isError?: boolean }
  /** 会話の途中で起きたこと（作者が中断した、など） */
  | { ts: string; turn: number; role: 'notice'; text: string };

/** 作者が返答を中断したときの記録 */
export const INTERRUPTED_TEXT = '中断しました';

export function parseLog(jsonl: string): LogEntry[] {
  const entries: LogEntry[] = [];
  for (const line of jsonl.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line) as LogEntry);
    } catch {
      // 壊れた行は飛ばす
    }
  }
  return entries;
}

/** 直近 n 往復分のログ */
export function lastTurns(entries: readonly LogEntry[], n: number): LogEntry[] {
  if (n <= 0) return [];
  const turns = [...new Set(entries.map((e) => e.turn))].sort((a, b) => a - b).slice(-n);
  const keep = new Set(turns);
  return entries.filter((e) => keep.has(e.turn));
}

/** turn の範囲 [from, to] のログ */
export function turnRange(entries: readonly LogEntry[], from: number, to: number): LogEntry[] {
  return entries.filter((e) => e.turn >= from && e.turn <= to);
}

/** 長い文は真ん中を省く（結論や質問は終わりに書かれることが多いので、終わりも残す） */
const clip = (s: string, max: number) => {
  if (s.length <= max) return s;
  const head = Math.ceil(max * 0.55);
  return `${s.slice(0, head)}…（中略、全${s.length}字）…${s.slice(s.length - (max - head))}`;
};

/** 人と AI が読むための文字列にする */
export function formatLog(entries: readonly LogEntry[], maxCharsPerEntry = 1500): string {
  const lines: string[] = [];
  let lastTurn = -1;
  for (const e of entries) {
    if (e.turn !== lastTurn) {
      lines.push(`### 往復 ${e.turn}`);
      lastTurn = e.turn;
    }
    if (e.role === 'tool') {
      lines.push(`- [ツール${e.isError ? '・失敗' : ''}] ${e.name} ${clip(e.input, 200)}`);
    } else if (e.role === 'notice') {
      lines.push(`- [作者の操作] ${e.text}`);
    } else {
      const attached =
        e.role === 'user' && e.attachments?.length ? `\n（添付：${e.attachments.join('、')}）` : '';
      lines.push(`**${e.role === 'user' ? '作者' : 'エージェント'}**: ${clip(e.text, maxCharsPerEntry)}${attached}`);
    }
  }
  return lines.join('\n');
}

/**
 * 引き継ぎに入れる直近の会話。終わりの2往復は詳しく、それより前は発言だけを短くする
 * （要約が古いときに多くの往復を渡しても、長くなりすぎないように）
 */
export function formatRecentLog(entries: readonly LogEntry[], detailedTurns = 2): string {
  const turns = [...new Set(entries.map((e) => e.turn))].sort((a, b) => a - b);
  const detailed = new Set(turns.slice(-detailedTurns));
  const older = entries.filter((e) => !detailed.has(e.turn) && e.role !== 'tool');
  const recent = entries.filter((e) => detailed.has(e.turn));
  return [formatLog(older, 600), formatLog(recent, 2000)].filter(Boolean).join('\n');
}
