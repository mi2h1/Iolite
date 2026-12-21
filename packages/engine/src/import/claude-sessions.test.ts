import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  claudeStoreDirFor,
  hasImportedMemory,
  mergeMemoryIntoNotes,
  readClaudeMemory,
  readSessionFile,
  scanClaudeSessions,
} from './claude-sessions.ts';

// 一時フォルダの中の作業フォルダは除かれるので、記録の置き場だけを一時フォルダに作る
const root = mkdtempSync(path.join(tmpdir(), 'iolite-claude-'));
const cwd = process.cwd();
afterAll(() => rmSync(root, { recursive: true, force: true }));

const line = (v: object) => JSON.stringify(v);

function writeSession(dir: string, id: string, lines: object[]) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${id}.jsonl`), `${lines.map(line).join('\n')}\nこわれた行\n`);
}

describe('Claude のセッションの読み取り', () => {
  const projects = path.join(root, 'projects');
  const folder = path.join(projects, 'repo');
  writeSession(folder, 's1', [
    { type: 'user', isMeta: true, message: { content: '<local-command-caveat>' }, cwd, entrypoint: 'claude-desktop' },
    { type: 'user', message: { content: '<command-name>/clear</command-name>' }, cwd, timestamp: '2026-12-01T00:00:00Z' },
    { type: 'user', message: { content: '画面の色を  直したい\n詳しくは…' }, cwd, entrypoint: 'claude-desktop', timestamp: '2026-12-01T00:01:00Z' },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'はい' }] }, timestamp: '2026-12-01T00:02:00Z' },
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] }, cwd },
    { type: 'user', message: { content: [{ type: 'text', text: '続けて' }] }, cwd, gitBranch: 'main', timestamp: '2026-12-02T00:00:00Z' },
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] }, cwd, gitBranch: 'feat/colors' },
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] }, cwd, gitBranch: 'HEAD' },
    { type: 'ai-title', aiTitle: '色の修正' },
  ]);
  writeSession(folder, 's2', [
    { type: 'user', message: { content: 'SDK から' }, cwd, entrypoint: 'sdk-cli', timestamp: '2026-12-03T00:00:00Z' },
  ]);
  writeSession(path.join(projects, 'ssh-abc'), 's3', [{ type: 'user', message: { content: 'サーバー' }, cwd }]);
  mkdirSync(path.join(folder, 'memory'), { recursive: true });
  writeFileSync(path.join(folder, 'memory', 'MEMORY.md'), '- 目次\n');
  writeFileSync(path.join(folder, 'memory', 'no-emoji.md'), '---\nname: no-emoji\n---\n\n絵文字を使わない\n');

  it('作者の発言・作業フォルダ・名前・最後の時刻を読む（コマンドや道具の結果は数えない）', async () => {
    const info = await readSessionFile(path.join(folder, 's1.jsonl'));
    expect(info).toMatchObject({
      sessionId: 's1',
      cwd,
      title: '色の修正',
      firstPrompt: '画面の色を 直したい 詳しくは…',
      userTurns: 2,
      lastAt: '2026-12-02T00:00:00Z',
      branch: 'feat/colors',
    });
  });

  it('途中で作業フォルダを変えたセッションは、最後の発言の作業フォルダにまとめる', async () => {
    const moved = path.join(root, 'moved');
    writeSession(moved, 's4', [
      { type: 'user', message: { content: '最初は親のフォルダで' }, cwd: path.dirname(cwd), timestamp: '2026-12-04T00:00:00Z' },
      { type: 'user', message: { content: 'フォルダを変えてから' }, cwd, timestamp: '2026-12-04T00:01:00Z' },
    ]);
    expect((await readSessionFile(path.join(moved, 's4.jsonl')))?.cwd).toBe(cwd);
    // 記録の置き場は、英数字以外を - にした名前のフォルダ
    expect(path.basename(claudeStoreDirFor('D:\\Users\\me\\claude\\Iolite', root))).toBe('D--Users-me-claude-Iolite');
  });

  it('Iolite・SDK から動かしたもの、SSH の先のものは一覧に出さない', async () => {
    const list = await scanClaudeSessions(projects);
    expect(list.map((s) => s.sessionId)).toEqual(['s1']);
  });

  it('メモリーは目次を除いてまとめ、project.md に区切り付きで書く（取り込み直しは置き換え）', async () => {
    const memory = await readClaudeMemory(folder);
    expect(memory).toBe('### no-emoji\n\n絵文字を使わない');
    const once = mergeMemoryIntoNotes('# 目的\n\n色の一覧', memory!, '2026-12-21');
    expect(once).toContain('# 目的');
    expect(once).toContain('## Claude のメモリー（2026-12-21 に取り込み）');
    expect(hasImportedMemory(once)).toBe(true);
    const twice = mergeMemoryIntoNotes(once, '### 新しい\n\n内容', '2026-12-22');
    expect(twice).not.toContain('絵文字を使わない');
    expect(twice.match(/Claude のメモリー/g)).toHaveLength(1);
  });
});
