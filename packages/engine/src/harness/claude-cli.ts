/**
 * 簡易ハーネス：エンジン経由で Claude Code CLI と対話し、
 * ストリーミング・ツール実行・許可の確認・使用量が取れることを確かめる（スレッドや要約は使わない）。
 *
 * 使い方：
 *   pnpm --filter @iolite/engine harness -- --cwd <作業フォルダ> [--model haiku] [--resume <セッションID>]
 * 終了は「/exit」。返答中に Ctrl+C を押すと返答を止める。
 */
import { createInterface } from 'node:readline/promises';
import { parseArgs, styleText } from 'node:util';
import { ClaudeCodeSession } from '../agents/claude-code/session.ts';
import { dim, endStream, type PrintState, printEvent, short } from './print.ts';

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

const printState: PrintState = { streaming: false };
let turnDone: (() => void) | undefined;
let busy = false;
let exited = false;

session.on((e) => {
  if (e.type === 'permission_request') {
    endStream(printState);
    console.log(styleText('yellow', `\n[許可の確認] ${e.toolName}: ${e.description ?? ''}`));
    console.log(dim(short(e.input, 400)));
    void rl.question(styleText('yellow', '許可しますか？ [y/N] ')).then((answer) => {
      session.respondPermission(
        e.requestId,
        answer.trim().toLowerCase() === 'y' ? { behavior: 'allow' } : { behavior: 'deny', message: '作者が拒否しました' },
      );
    });
    return;
  }
  printEvent(e, printState);
  if (e.type === 'turn_completed') turnDone?.();
  if (e.type === 'exited') {
    exited = true;
    turnDone?.();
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
