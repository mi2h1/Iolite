/** 画面に出すための小さな整形 */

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

/** ツールの入力のうち、一目で分かる部分（コマンド・ファイル名など） */
export function toolHeadline(name: string, input: unknown): string {
  const o = asObject(input);
  if (o) {
    for (const key of ['command', 'file_path', 'path', 'pattern', 'url', 'query', 'description']) {
      const v = o[key];
      if (typeof v === 'string' && v) return v.split('\n')[0] ?? v;
    }
  }
  const s = typeof input === 'string' ? input : (JSON.stringify(input) ?? '');
  return s.length > 120 ? `${s.slice(0, 120)}…` : s === '{}' ? '' : s;
}

/** ツールの入力の全体（折りたたみの中に出す） */
export function toolDetail(input: unknown): string {
  const o = asObject(input);
  if (o) return JSON.stringify(o, null, 2);
  return typeof input === 'string' ? input : (JSON.stringify(input, null, 2) ?? '');
}

/** MCP の道具の名前（mcp__iolite__write_handover）を読みやすくする */
export function toolLabel(name: string): string {
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  return m ? `${m[2]}（${m[1]}）` : name;
}

export const percent = (ratio: number) => `${(ratio * 100).toFixed(ratio < 0.1 ? 1 : 0)}%`;

const WINDOW_NAMES: Record<string, string> = { five_hour: '5時間', seven_day: '7日' };
export const windowName = (name: string) => WINDOW_NAMES[name] ?? name;
