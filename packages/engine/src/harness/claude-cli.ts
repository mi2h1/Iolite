/**
 * 簡易ハーネス：エンジン経由で Claude Code CLI と対話し、
 * ストリーミング・ツール実行・許可の確認・使用量が取れることを確かめる。
 *
 * 使い方：
 *   pnpm --filter @iolite/engine harness -- --cwd <作業フォルダ> [--model haiku] [--resume <セッションID>]
 * 終了は「/exit」。返答中に Ctrl+C を押すと返答を止める。
 */
import { createInterface } from 'node:readline/promises';
import { parseArgs, styleText } from 'node:util';
import { ClaudeCodeSession } from '../agents/claude-code/session.ts';
import type { AgentEvent } from '../agents/types.ts';

const { values } = parseArgs({
  options: {
    cwd: { type: 'string', default: process.cwd() },
    model: { type: 'string' },
    resume: { type: 'string' },
  },
});

const rl = createInterface({ input: process.stdin, output: process.stdout });
const session = new ClaudeCodeSession({
  cwd: values.cwd,
  model: values.model,
  resumeSessionId: values.resume,
});

const dim = (s: string) => styleText('dim', s);
const short = (v: unknown, n = 160) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > n ? `${s.slice(0, n)}…` : s;
};

let turnDone: (() => void) | undefined;
let streaming = false;
let busy = false;
let exited = false;

const endStream = () => {
  if (streaming) process.stdout.write('\n');
  streaming = false;
};

async function askPermission(e: Extract<AgentEvent, { type: 'permission_request' }>) {
  endStream();
  console.log(styleText('yellow', `\n[許可の確認] ${e.toolName}: ${e.description ?? ''}`));
  console.log(dim(short(e.input, 400)));
  const answer = (await rl.question(styleText('yellow', '許可しますか？ [y/N] '))).trim().toLowerCase();
  session.respondPermission(
    e.requestId,
    answer === 'y' ? { behavior: 'allow' } : { behavior: 'deny', message: '作者が拒否しました' },
  );
}

session.on((e) => {
  switch (e.type) {
    case 'session_started':
      console.log(dim(`[セッション] ${e.sessionId} / ${e.model} / ${e.cwd}`));
      break;
    case 'thinking':
      endStream();
      console.log(dim('[考え中…]'));
      break;
    case 'text_delta':
      if (!streaming) process.stdout.write(styleText('cyan', 'Claude> '));
      streaming = true;
      process.stdout.write(e.text);
      break;
    case 'tool_call':
      endStream();
      console.log(styleText('magenta', `[ツール] ${e.name} ${short(e.input)}`));
      break;
    case 'tool_result':
      console.log(dim(`[結果${e.isError ? '・エラー' : ''}] ${short(e.content)}`));
      break;
    case 'permission_request':
      void askPermission(e);
      break;
    case 'turn_completed': {
      endStream();
      const u = e.contextUsage;
      const usage = u
        ? `コンテキスト ${u.used.toLocaleString()} / ${u.size.toLocaleString()}（${(u.ratio * 100).toFixed(1)}%）`
        : 'コンテキスト不明';
      const cost = e.costUsd !== undefined ? ` / 参考料金 $${e.costUsd.toFixed(4)}` : '';
      console.log(dim(`[完了${e.isError ? '・エラー' : ''}] ${usage}${cost}`));
      if (e.isError) console.log(styleText('red', e.resultText));
      turnDone?.();
      break;
    }
    case 'rate_limit':
      console.log(
        dim(`[利用上限] ${e.windows.map((w) => `${w.name} ${(w.utilization * 100).toFixed(0)}%`).join(' / ')}`),
      );
      break;
    case 'stderr':
      process.stderr.write(styleText('red', e.text));
      break;
    case 'exited':
      exited = true;
      console.log(dim(`[終了] コード ${e.code}`));
      turnDone?.();
      break;
    default:
      break;
  }
});

rl.on('SIGINT', () => {
  if (busy) {
    console.log(dim('\n[中断します]'));
    void session.interrupt();
  } else {
    void shutdown();
  }
});

async function shutdown() {
  rl.close();
  await session.close();
  process.exit(0);
}

console.log(dim('Iolite 簡易ハーネス（/exit で終了）'));
while (!exited) {
  const text = (await rl.question(styleText('green', 'あなた> '))).trim();
  if (!text) continue;
  if (text === '/exit') break;
  busy = true;
  await new Promise<void>((resolve) => {
    turnDone = resolve;
    session.send(text);
  });
  busy = false;
}
await shutdown();
