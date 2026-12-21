/**
 * スレッドの会話ログ（log.jsonl）の形式と整形。
 * 1行が1件。turn は「作者の発言1つ＋エージェントの返答」をひとまとまりとした通し番号。
 */

export type LogEntry =
  | { ts: string; turn: number; role: 'user'; text: string; attachments?: string[] }
  | { ts: string; turn: number; role: 'assistant'; text: string }
  | { ts: string; turn: number; role: 'tool'; name: string; input: string; isError?: boolean };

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

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…（以下略、${s.length}字）` : s);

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
    } else {
      const attached =
        e.role === 'user' && e.attachments?.length ? `\n（添付：${e.attachments.join('、')}）` : '';
      lines.push(`**${e.role === 'user' ? '作者' : 'エージェント'}**: ${clip(e.text, maxCharsPerEntry)}${attached}`);
    }
  }
  return lines.join('\n');
}
