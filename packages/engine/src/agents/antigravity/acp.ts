/**
 * Antigravity CLI の ACP（Agent Client Protocol。stdio の JSON-RPC 2.0）の、Iolite との読み替え。
 * 道具の名前は、画面の表示（Bash・Read・Edit など）と Iolite の道具（mcp__iolite__…）に合わせて読み替える。
 */
import type { Effort, PermissionMode } from '../types.ts';

type Json = Record<string, unknown>;
export const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);

/** Iolite の道具（MCP サーバー iolite）の名前。agy は前置きを付けずに呼ぶことがあるので、これで見分ける */
const IOLITE_TOOL_NAMES = new Set([
  'write_handover',
  'read_thread_log',
  'update_plan',
  'show_visual',
  'list_threads',
  'read_thread',
  'ask_thread',
]);

/** agy の道具を、画面で見慣れた名前と入力の形に読み替える */
export function mapTool(name: string, args: unknown): { name: string; input: unknown } {
  const a = isObj(args) ? args : {};
  // MCP の道具は call_mcp_tool（サーバーの名前・道具の名前・引数）で呼ばれる
  if (name === 'call_mcp_tool' && typeof a['ToolName'] === 'string') {
    const server = typeof a['ServerName'] === 'string' ? a['ServerName'] : 'unknown';
    return { name: `mcp__${server}__${a['ToolName']}`, input: a['Arguments'] ?? {} };
  }
  const iolite = /^(?:mcp[_.]+)?iolite[_.:]+(.+)$/.exec(name)?.[1] ?? (IOLITE_TOOL_NAMES.has(name) || name.startsWith('preview_') ? name : undefined);
  if (iolite) return { name: `mcp__iolite__${iolite}`, input: args };
  // agy 自身のやることリストは、Iolite のやることリストと同じに扱う（操作の行には出さず、カードで見せる）
  if (name === 'update_steps') return { name: 'mcp__iolite__update_plan', input: args };
  const file = str(a['AbsolutePath']) ?? str(a['TargetFile']) ?? str(a['Path']) ?? str(a['FilePath']);
  switch (name) {
    case 'run_command':
      return { name: 'Bash', input: { command: str(a['CommandLine']) ?? '', description: str(a['toolSummary']) } };
    case 'write_file':
    case 'write_to_file':
      return { name: 'Write', input: { file_path: file ?? '', content: str(a['Content']) ?? str(a['CodeContent']) } };
    case 'view_file':
    case 'read_file':
      return { name: 'Read', input: { file_path: file ?? '' } };
    case 'replace_file_content':
    case 'multi_replace_file_content':
    case 'edit_file':
      return { name: 'Edit', input: { file_path: file ?? '' } };
    case 'grep_search':
      return { name: 'Grep', input: { pattern: str(a['Query']) ?? str(a['Pattern']) ?? '', path: str(a['SearchPath']) } };
    case 'find_by_name':
      return { name: 'Glob', input: { pattern: str(a['Pattern']) ?? '', path: str(a['SearchDirectory']) } };
    case 'list_dir':
      return { name: 'LS', input: { path: str(a['DirectoryPath']) ?? file ?? '' } };
    case 'read_url_content':
      return { name: 'WebFetch', input: { url: str(a['Url']) ?? '' } };
    case 'search_web':
      return { name: 'WebSearch', input: { query: str(a['query']) ?? str(a['Query']) ?? '' } };
    default:
      return { name, input: args };
  }
}

/** 道具の結果を文にする（content の文・差分、なければ rawOutput） */
export function toolResultText(update: Json): string {
  const parts: string[] = [];
  if (Array.isArray(update['content'])) {
    for (const c of update['content']) {
      if (!isObj(c)) continue;
      if (c['type'] === 'content' && isObj(c['content']) && typeof c['content']['text'] === 'string') parts.push(c['content']['text']);
      if (c['type'] === 'diff' && typeof c['path'] === 'string') parts.push(`${c['path']} を変更`);
    }
  }
  if (parts.length === 0 && update['rawOutput'] !== undefined) {
    const raw = update['rawOutput'];
    parts.push(typeof raw === 'string' ? raw : JSON.stringify(raw));
  }
  return parts.join('\n').slice(0, 4000);
}

/** Iolite の権限のモード → agy のモード（「すべて許可」は起動のときのフラグで行うので、途中では auto にする） */
export function toAgyMode(mode: PermissionMode): string {
  switch (mode) {
    case 'acceptEdits':
      return 'accept-edits';
    case 'plan':
      return 'plan';
    case 'auto':
    case 'bypassPermissions':
      return 'auto';
    default:
      return 'default';
  }
}

export function fromAgyMode(mode: string): PermissionMode | undefined {
  return ({ default: 'default', 'accept-edits': 'acceptEdits', plan: 'plan', auto: 'auto' } as const)[
    mode as 'default' | 'accept-edits' | 'plan' | 'auto'
  ];
}

/** 思考の量 → agy の thought_level（agy は max がないので xhigh にする） */
export function toThoughtLevel(effort: Effort | undefined): string | undefined {
  if (!effort) return undefined;
  return effort === 'max' ? 'xhigh' : effort;
}

/** Claude Code 向けの MCP の設定（mcp.json）を、ACP の mcpServers に変える */
export function toAcpMcpServers(config: unknown): { name: string; command: string; args: string[]; env: { name: string; value: string }[] }[] {
  if (!isObj(config) || !isObj(config['mcpServers'])) return [];
  return Object.entries(config['mcpServers']).flatMap(([name, s]) => {
    if (!isObj(s) || typeof s['command'] !== 'string') return [];
    const args = Array.isArray(s['args']) ? s['args'].filter((a): a is string => typeof a === 'string') : [];
    const env = isObj(s['env'])
      ? Object.entries(s['env']).flatMap(([k, v]) => (typeof v === 'string' ? [{ name: k, value: v }] : []))
      : [];
    return [{ name, command: s['command'], args, env }];
  });
}

/** agy のやることリスト（update_steps の steps、または ACP の plan の entries）を、Iolite のやることリストの形にする */
export function toPlanItems(value: unknown): { content: string; status: 'pending' | 'in_progress' | 'completed' }[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.flatMap((v) => {
    if (!isObj(v)) return [];
    const content = str(v['title']) ?? str(v['content']) ?? str(v['description']);
    if (!content) return [];
    const raw = str(v['status']) ?? 'pending';
    const status = raw === 'completed' || raw === 'done' ? 'completed' : raw === 'in_progress' ? 'in_progress' : 'pending';
    return [{ content, status } as const];
  });
  return items.length > 0 ? items : undefined;
}

/** 道具の結果の画像（content の image、または rawOutput の中の画像）を取り出す */
export function toolResultImages(update: Json): { mediaType: string; data: string }[] {
  const out: { mediaType: string; data: string }[] = [];
  if (Array.isArray(update['content'])) {
    for (const c of update['content']) {
      const inner = isObj(c) && isObj(c['content']) ? c['content'] : undefined;
      if (inner && inner['type'] === 'image' && typeof inner['data'] === 'string') {
        out.push({ mediaType: str(inner['mimeType']) ?? 'image/png', data: inner['data'] });
      }
    }
  }
  return out.slice(0, 4);
}
