/**
 * スレッドのハーネス：スレッド・再開パケット・要約・セッションの自動入れ替えを、実物の CLI で試す。
 *
 * 使い方：
 *   pnpm --filter @iolite/engine thread -- --repo <リポジトリ> [--thread <ID>] [--title <名前>]
 *        [--model haiku] [--threshold 0.4] [--summary-every 10]
 *
 * コマンド：/exit 終了（要約を更新してから）、/swap 入れ替え、/summary 要約を表示、
 *           /threads スレッド一覧、/save セーブデータを commit・push
 * セーブデータはそのリポジトリの iolite/state ブランチに書く（/save するまで commit はしない）。
 */
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs, styleText } from 'node:util';
import { ClaudeCodeSession } from '../agents/claude-code/session.ts';
import { collectEnvSecrets } from '../store/redact.ts';
import { StateStore } from '../store/state-store.ts';
import { renderSummary } from '../threads/summary.ts';
import { ThreadSession } from '../threads/thread-session.ts';
import { ThreadStore } from '../threads/thread-store.ts';
import { dim, endStream, type PrintState, printEvent, short } from './print.ts';

const { values } = parseArgs({
  options: {
    repo: { type: 'string', default: process.cwd() },
    thread: { type: 'string' },
    title: { type: 'string', default: 'ハーネスのスレッド' },
    model: { type: 'string' },
    threshold: { type: 'string' },
    'summary-every': { type: 'string' },
  },
});

const repo = path.resolve(values.repo);
const store = await StateStore.open({ repoPath: repo, knownSecrets: collectEnvSecrets(repo) });
const threads = new ThreadStore(store);

const threadId = values.thread ?? (await threads.create({ title: values.title })).id;
const meta = await threads.meta(threadId);
if (!meta) throw new Error(`スレッド ${threadId} が見つかりません`);

// 開発中は MCP サーバーをソースのまま Node で動かす（配布版の扱いはステップ9で決める）
const mcpServerScript = path.resolve(import.meta.dirname, '../../../mcp-iolite/src/server.ts');

const settings: Record<string, number> = {};
if (values.threshold) settings['swapThreshold'] = Number(values.threshold);
if (values['summary-every']) settings['summaryEveryTurns'] = Number(values['summary-every']);

const session = new ThreadSession({
  threads,
  threadId,
  cwd: repo,
  projectRoot: repo,
  mcpServer: { command: process.execPath, args: [mcpServerScript] },
  runtimeDir: path.join(tmpdir(), 'iolite-runtime'),
  settings,
  createAgent: (launch) => new ClaudeCodeSession({ ...launch, model: values.model }),
});

const rl = createInterface({ input: process.stdin, output: process.stdout });
const printState: PrintState = { streaming: false };
let busy = false;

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
  console.log(dim('[終了します：要約を更新しています…]'));
  busy = true;
  await session.close({ summarize: true });
  rl.close();
  process.exit(0);
}

const s = settings;
console.log(dim(`スレッド ${threadId}「${meta.title}」`));
console.log(dim(`セーブデータ：${store.worktreePath}`));
console.log(
  dim(`入れ替え ${((s['swapThreshold'] ?? session.settings.swapThreshold) * 100).toFixed(0)}% / 要約は ${session.settings.summaryEveryTurns} 往復ごと`),
);
console.log(dim('コマンド：/exit /swap /summary /threads /save'));

for (;;) {
  const text = (await rl.question(styleText('green', 'あなた> '))).trim();
  if (!text) continue;
  if (text === '/exit') break;
  if (text === '/summary') {
    const summary = await threads.summary(threadId);
    console.log(summary ? renderSummary(summary) : dim('（まだ要約はありません）'));
    continue;
  }
  if (text === '/threads') {
    for (const t of await threads.list()) console.log(`${t.id}  ${t.title}${t.id === threadId ? dim('（今のスレッド）') : ''}`);
    continue;
  }
  if (text === '/save') {
    console.log(dim(JSON.stringify(await store.save(`スレッド ${threadId} を保存`))));
    continue;
  }
  busy = true;
  try {
    if (text === '/swap') await session.swap('manual');
    else await session.send(text);
  } catch (err) {
    console.log(styleText('red', (err as Error).message));
  } finally {
    busy = false;
  }
}
await shutdown();
