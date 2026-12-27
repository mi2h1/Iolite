/** 画面に出すための文言と整形（文言は短く標準的な UI の言葉にそろえる） */

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** ログから読んだツールの入力は JSON 文字列のことがある */
function asObject(input: unknown): Record<string, unknown> | undefined {
  if (isObj(input)) return input;
  if (typeof input === 'string') {
    try {
      const v: unknown = JSON.parse(input);
      return isObj(v) ? v : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** ツールの種類 */
export type ToolKind = 'read' | 'search' | 'edit' | 'command' | 'web' | 'summary' | 'agent' | 'other';

const KIND_OF: Record<string, ToolKind> = {
  Read: 'read',
  Grep: 'search',
  Glob: 'search',
  Edit: 'edit',
  MultiEdit: 'edit',
  Write: 'edit',
  NotebookEdit: 'edit',
  Bash: 'command',
  PowerShell: 'command',
  WebFetch: 'web',
  WebSearch: 'web',
  Task: 'agent',
  Agent: 'agent',
  mcp__iolite__write_handover: 'summary',
  mcp__iolite__read_thread_log: 'read',
  mcp__iolite__list_threads: 'read',
  mcp__iolite__read_thread: 'read',
  mcp__iolite__ask_thread: 'agent',
};

export const toolKind = (name: string): ToolKind => KIND_OF[name] ?? 'other';

const LABEL_OF: Record<string, string> = {
  Read: '読み取り',
  Grep: '検索',
  Glob: '検索',
  Edit: '編集',
  MultiEdit: '編集',
  Write: '書き込み',
  NotebookEdit: '編集',
  Bash: 'コマンド',
  PowerShell: 'コマンド',
  WebFetch: 'Web 取得',
  WebSearch: 'Web 検索',
  Task: 'サブエージェント',
  Agent: 'サブエージェント',
  TodoWrite: 'タスク',
  AskUserQuestion: '質問',
  mcp__iolite__write_handover: '要約の更新',
  mcp__iolite__update_plan: 'やることの更新',
  mcp__iolite__show_visual: '図の表示',
  mcp__iolite__read_thread_log: 'ログ読み取り',
  mcp__iolite__list_threads: 'スレッドの一覧',
  mcp__iolite__read_thread: 'ほかのスレッドを読む',
  mcp__iolite__ask_thread: 'ほかのスレッドに質問',
};

/** ツールの名前を日本語の短いラベルに（知らない名前はそのまま。MCP は道具名だけ） */
export function toolLabel(name: string): string {
  const known = LABEL_OF[name];
  if (known) return known;
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  return m ? (m[2] ?? name) : name;
}

/** 書き方の違い（/d/repo・D:\repo・末尾の区切り）をそろえる。Windows のパスは大文字小文字を区別しない */
function normalizeFolder(folder: string): string {
  const s = folder
    .replaceAll('\\', '/')
    .replace(/^\/([a-zA-Z])(?=\/|$)/, '$1:')
    .replace(/\/+$/, '');
  return /^[a-zA-Z]:/.test(s) ? s.toLowerCase() : s;
}

/** コマンドの頭の「作業フォルダへの cd」を省く（もともとそこで動くため）。ほかのフォルダへの cd は残す */
export function omitCd(command: string, cwd: string | undefined): string {
  if (!cwd) return command;
  const m = /^\s*(?:cd|Set-Location)\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|"']+))[ \t]*(?:&&|;|\r?\n)\s*(?=\S)/i.exec(command);
  const target = m?.[1] ?? m?.[2] ?? m?.[3];
  return m && target && normalizeFolder(target) === normalizeFolder(cwd) ? command.slice(m[0].length) : command;
}

/** ツールの入力のうち、一目で分かる部分（コマンド・ファイル名など）。cwd を渡すと、そこへの cd を省く */
export function toolHeadline(_name: string, input: unknown, cwd?: string): string {
  const o = asObject(input);
  if (o) {
    if (typeof o.command === 'string' && o.command) return omitCd(o.command, cwd).split('\n')[0] ?? '';
    const first = Array.isArray(o.questions) ? (o.questions as unknown[])[0] : undefined;
    if (isObj(first) && typeof first.question === 'string') return first.question;
    for (const key of ['file_path', 'notebook_path', 'path', 'pattern', 'url', 'query', 'description', 'now']) {
      const v = o[key];
      if (typeof v === 'string' && v) return v.split('\n')[0] ?? v;
    }
  }
  const s = typeof input === 'string' ? input : (JSON.stringify(input) ?? '');
  return s === '{}' ? '' : s.length > 120 ? `${s.slice(0, 120)}…` : s;
}

/** ツールの入力の全体（くわしく見るとき） */
export function toolDetail(input: unknown): string {
  const o = asObject(input);
  if (o) return JSON.stringify(o, null, 2);
  return typeof input === 'string' ? input : (JSON.stringify(input, null, 2) ?? '');
}

const countLines = (s: string) => (s.trim() ? s.trimEnd().split(/\r?\n/).length : 0);

/** ツールの結果の一言（読み取り＝行数、検索＝件数、失敗＝「失敗」） */
export function toolResultSummary(name: string, result: string | undefined, isError: boolean | undefined): string {
  if (result === undefined) return '';
  if (isError) return '失敗';
  switch (toolKind(name)) {
    case 'read':
      return `${countLines(result)} 行`;
    case 'search':
      return `${countLines(result)} 件`;
    default:
      return '完了';
  }
}

/** 許可の確認の見出し */
export function permissionTitle(name: string): string {
  switch (toolKind(name)) {
    case 'command':
      return 'コマンドの実行を許可しますか？';
    case 'edit':
      return 'ファイルの編集を許可しますか？';
    case 'web':
      return 'Web へのアクセスを許可しますか？';
    default:
      return `「${toolLabel(name)}」の実行を許可しますか？`;
  }
}

export const percent = (ratio: number) => `${Math.round(ratio * 100)}%`;

/** 「12分前」のような書き方 */
export function relativeTime(iso: string | undefined, now = Date.now()): string {
  if (!iso) return '';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return '';
  const minutes = Math.floor((now - t) / 60_000);
  if (minutes < 1) return 'たった今';
  if (minutes < 60) return `${minutes}分前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}時間前`;
  if (hours < 48) return '昨日';
  const d = new Date(t);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export const clockTime = (date: Date) => date.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });

/** 利用上限の枠 */
const WINDOWS: Record<string, { label: string; ms: number }> = {
  five_hour: { label: '5時間', ms: 5 * 60 * 60 * 1000 },
  seven_day: { label: '7日', ms: 7 * 24 * 60 * 60 * 1000 },
};

export const windowLabel = (name: string) => WINDOWS[name]?.label ?? name;

/** 枠の中で、今どこまで時間が進んだか（0〜1）。リセットの時刻が分からなければ undefined */
export function windowElapsed(name: string, resetsAt: number | undefined, now = Date.now()): number | undefined {
  const w = WINDOWS[name];
  if (!w || !resetsAt) return undefined;
  const remaining = resetsAt * 1000 - now;
  return Math.min(Math.max(1 - remaining / w.ms, 0), 1);
}

/** リセットの時刻（今日なら時刻だけ、別の日なら日付も） */
export function resetText(resetsAt: number | undefined, now = new Date()): string {
  if (!resetsAt) return '';
  const d = new Date(resetsAt * 1000);
  const sameDay = d.toDateString() === now.toDateString();
  return sameDay ? clockTime(d) : `${d.getMonth() + 1}/${d.getDate()} ${clockTime(d)}`;
}

/** リセットまでの残り時間 */
export function remainingText(resetsAt: number | undefined, now = Date.now()): string {
  if (!resetsAt) return '';
  const minutes = Math.max(Math.round((resetsAt * 1000 - now) / 60_000), 0);
  if (minutes < 60) return `${minutes}分`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}時間${minutes % 60 ? `${minutes % 60}分` : ''}`;
  return `${Math.floor(hours / 24)}日${hours % 24 ? `${hours % 24}時間` : ''}`;
}

/** 使用率の色（80% で黄、95% で赤） */
/** 上限への近さの色：80% で黄、95% で赤 */
export const usageTone = (ratio: number) => (ratio >= 0.95 ? 'danger' : ratio >= 0.8 ? 'warn' : '');

/** コンテキストの色：切り替えの線までの進み具合で決める（80% で黄、95% で赤） */
export const contextTone = (ratio: number, threshold: number) => usageTone(threshold > 0 ? ratio / threshold : 0);

/** p が folder の中か（Windows・Mac のパスは大文字小文字を区別しない） */
export function isInFolder(folder: string, p: string): boolean {
  const norm = (s: string) => {
    const t = s.replace(/[\\/]+/g, '/').replace(/\/$/, '');
    return s.startsWith('/') ? t : t.toLowerCase();
  };
  return norm(p).startsWith(`${norm(folder)}/`);
}
