import { describe, expect, it } from 'vitest';
import { mapTool, toAcpMcpServers, toAgyMode, toolResultText, toThoughtLevel } from './acp.ts';
import { resolveAgyBinary } from './resolve-binary.ts';
import { parseAgyModels, parseAgyUsage } from './status.ts';

describe('Antigravity（ACP）の読み替え', () => {
  it('道具の名前を画面の名前と Iolite の道具に合わせる', () => {
    expect(mapTool('run_command', { CommandLine: 'echo hi', toolSummary: 'echo' })).toEqual({
      name: 'Bash',
      input: { command: 'echo hi', description: 'echo' },
    });
    expect(mapTool('write_file', { Path: 'C:\\a.txt', Content: 'hi' })).toMatchObject({ name: 'Write', input: { file_path: 'C:\\a.txt' } });
    expect(mapTool('update_plan', {}).name).toBe('mcp__iolite__update_plan');
    expect(mapTool('mcp_iolite_write_handover', {}).name).toBe('mcp__iolite__write_handover');
    expect(mapTool('something_new', { a: 1 })).toEqual({ name: 'something_new', input: { a: 1 } });
    expect(mapTool('call_mcp_tool', { ServerName: 'iolite', ToolName: 'update_plan', Arguments: { items: [] } })).toEqual({
      name: 'mcp__iolite__update_plan',
      input: { items: [] },
    });
    expect(mapTool('update_steps', {}).name).toBe('mcp__iolite__update_plan');
  });

  it('結果の文・モード・思考の量・MCP の設定を変える', () => {
    expect(toolResultText({ content: [{ type: 'content', content: { type: 'text', text: 'hi' } }, { type: 'diff', path: 'a.ts' }] })).toBe(
      'hi\na.ts を変更',
    );
    expect(toolResultText({ rawOutput: { out: 1 } })).toBe('{"out":1}');
    expect([toAgyMode('acceptEdits'), toAgyMode('bypassPermissions'), toAgyMode('default')]).toEqual(['accept-edits', 'auto', 'default']);
    expect([toThoughtLevel('max'), toThoughtLevel('low'), toThoughtLevel(undefined)]).toEqual(['xhigh', 'low', undefined]);
    expect(toAcpMcpServers({ mcpServers: { iolite: { command: 'node', args: ['s.js'], env: { A: '1' } } } })).toEqual([
      { name: 'iolite', command: 'node', args: ['s.js'], env: [{ name: 'A', value: '1' }] },
    ]);
  });

  it('agy のモデルの一覧と利用上限を読む', () => {
    expect(parseAgyModels('Fetching...\ngemini-4-neon-high\tGemini Neon (High)\ngemini-4-neon-low\tGemini Neon (Low)\nclaude-opus-5-5-low\tClaude Opus 5.5 (Low)\n')).toEqual([
      { value: 'gemini-4-neon', displayName: 'Gemini Neon' },
      { value: 'claude-opus-5-5', displayName: 'Claude Opus 5.5' },
    ]);
    const usage = parseAgyUsage(
      'Gemini Models\tWeekly Limit Remaining\t75%\t2026-12-28T21:00:55Z\nGemini Models\tFive Hour Limit Remaining\t100%\t2026-12-22T02:00:55Z\nClaude and GPT models\tFive Hour Limit Remaining\t100%\t\n',
    );
    expect(usage[0]).toEqual({
      name: 'Gemini Models',
      windows: [
        { name: 'seven_day', utilization: 0.25, resetsAt: Date.parse('2026-12-28T21:00:55Z') / 1000 },
        { name: 'five_hour', utilization: 0, resetsAt: Date.parse('2026-12-22T02:00:55Z') / 1000 },
      ],
    });
    expect(usage[1]?.windows).toEqual([{ name: 'five_hour', utilization: 0 }]);
  });

  it('agy の実行ファイルを、PATH になければ決まった置き場所から探す', () => {
    const found = resolveAgyBinary({
      platform: 'win32',
      pathEnv: 'C:\\bin',
      localAppData: 'C:\\Users\\me\\AppData\\Local',
      exists: (p) => p === 'C:\\Users\\me\\AppData\\Local\\agy\\bin\\agy.exe',
    });
    expect(found).toBe('C:\\Users\\me\\AppData\\Local\\agy\\bin\\agy.exe');
  });
});
