import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readThreadLog, type ToolContext, writeHandover } from './handlers.ts';

let dir = '';
let ctx: ToolContext;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'iolite-mcp-'));
  ctx = { threadDir: dir, summaryLimit: 1500, knownSecrets: ['env-secret-value-1'] };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const summaryFile = () => readFileSync(path.join(dir, 'summary.md'), 'utf8');

describe('write_handover', () => {
  it('最初の要約を書き、次は変わった項目だけ差し替える', async () => {
    const first = await writeHandover(ctx, { now: '雛形を作成中', purpose: 'アプリを作る', progress: '半分' });
    expect(first.isError).toBe(false);
    expect(summaryFile()).toContain('## 目的\nアプリを作る');

    await writeHandover(ctx, { progress: 'ほぼ完了' });
    const text = summaryFile();
    expect(text.startsWith('雛形を作成中\n')).toBe(true);
    expect(text).toContain('## 目的\nアプリを作る');
    expect(text).toContain('## 進捗\nほぼ完了');
  });

  it('書式が合わなければ保存せず、理由を返す', async () => {
    const r = await writeHandover(ctx, { purpose: '目的だけ' });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('今やっていること');

    const long = await writeHandover(ctx, { now: '作業中', progress: 'あ'.repeat(2000) });
    expect(long.isError).toBe(true);
    expect(long.text).toContain('長すぎます');
  });

  it('秘密情報は伏せ字にして保存する', async () => {
    const r = await writeHandover(ctx, { now: '作業中', decisions: 'キーは env-secret-value-1 を使う' });
    expect(r.text).toContain('伏せ字');
    expect(summaryFile()).not.toContain('env-secret-value-1');
  });
});

describe('read_thread_log', () => {
  it('直近や範囲を指定して読む', async () => {
    const lines = [1, 2, 3].flatMap((turn) => [
      { ts: '', turn, role: 'user', text: `質問${turn}` },
      { ts: '', turn, role: 'assistant', text: `答え${turn}` },
    ]);
    writeFileSync(path.join(dir, 'log.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');

    const last = await readThreadLog(ctx, { last: 1 });
    expect(last.text).toContain('質問3');
    expect(last.text).not.toContain('質問2');

    const range = await readThreadLog(ctx, { from: 1, to: 2 });
    expect(range.text).toContain('質問1');
    expect(range.text).toContain('答え2');
    expect(range.text).not.toContain('質問3');

    expect((await readThreadLog(ctx, { from: 9 })).text).toContain('ありません');
  });

  it('ログがなければそう返す', async () => {
    expect((await readThreadLog(ctx, {})).text).toBe('ログはまだありません');
  });
});
