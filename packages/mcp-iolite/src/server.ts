/**
 * MCP サーバー `iolite`（stdio）。エンジンがエージェントの起動時に --mcp-config で登録する。
 * 環境変数：
 *   IOLITE_THREAD_DIR     スレッドのフォルダ（必須）
 *   IOLITE_PROJECT_ROOT   プロジェクトのルート（.env から伏せ字の値を集める）
 *   IOLITE_SUMMARY_LIMIT  要約の上限（文字数）
 *   IOLITE_PREVIEW_SOCKET・IOLITE_PREVIEW_TOKEN  ブラウザペインへの通り道と合言葉（Iolite 本体が渡す）
 */
import { collectEnvSecrets } from '@iolite/engine';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { contextFromEnv, readThreadLog, type ToolResult, writeHandover } from './handlers.ts';
import {
  callPreview,
  type PreviewConsoleEntry,
  previewEndpointFromEnv,
  type PreviewMethod,
  type PreviewShot,
  type PreviewState,
} from './preview-protocol.ts';

const ctx = contextFromEnv(process.env);
const projectRoot = process.env['IOLITE_PROJECT_ROOT'];
if (projectRoot) ctx.knownSecrets = collectEnvSecrets(projectRoot);

const server = new McpServer({ name: 'iolite', version: '0.0.0' });

const asContent = (r: ToolResult) => ({ content: [{ type: 'text' as const, text: r.text }], isError: r.isError });

const section = (what: string) =>
  z.string().optional().describe(`${what}。変わったときだけ渡す（渡さなければ今のまま）。箇条書き可`);

server.registerTool(
  'write_handover',
  {
    description:
      'このスレッドの要約を更新する。セッションが入れ替わっても続きから作業できるように、' +
      '変わった項目だけを渡す。全体で約1,500字以内。Iolite から頼まれたとき、またはタスクの区切りで呼ぶ。',
    inputSchema: {
      now: z.string().optional().describe('今やっていること（1行。一覧画面に表示される）'),
      purpose: section('目的'),
      decisions: section('決定事項'),
      progress: section('進捗'),
      next: section('次にやること'),
      open: section('未解決の質問・課題'),
    },
  },
  async (input) => asContent(await writeHandover(ctx, input)),
);

server.registerTool(
  'read_thread_log',
  {
    description:
      'このスレッドの過去の会話ログを読む。再開時に渡された直近の会話より前のことを確かめたいときに使う。' +
      '範囲を指定しなければ直近5往復。',
    inputSchema: {
      last: z.number().int().positive().optional().describe('直近の何往復を読むか'),
      from: z.number().int().positive().optional().describe('読み始める往復の番号'),
      to: z.number().int().positive().optional().describe('読み終える往復の番号'),
    },
  },
  async (input) => asContent(await readThreadLog(ctx, input)),
);

// ---- ブラウザペイン（Iolite の右のパネル） ----

const previewEndpoint = previewEndpointFromEnv(process.env);

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

const fail = (text: string) => ({ content: [{ type: 'text' as const, text }] as Content[], isError: true });

/** ペインに求めて、答えを中身に変える */
async function preview(method: PreviewMethod, params: Record<string, unknown>, format: (result: unknown) => Content[]) {
  if (!previewEndpoint) return fail('ブラウザペインは Iolite のアプリの中でだけ使えます');
  try {
    return { content: format(await callPreview(previewEndpoint, method, params)), isError: false };
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
}

const stateText = (r: unknown) => {
  const s = r as PreviewState;
  return `${s.title || '（題名なし）'} — ${s.url}${s.loading ? '（読み込み中）' : ''}`;
};

const shotContent = (r: unknown): Content[] => {
  const shot = r as PreviewShot;
  return [
    { type: 'image', data: shot.data, mimeType: shot.mimeType },
    { type: 'text', text: `画面の大きさ ${shot.width}×${shot.height}（クリックの座標はこの画像の px）` },
  ];
};

server.registerTool(
  'preview_open',
  {
    description:
      'Iolite のブラウザペイン（作者の画面の右側）でページを開いて見せる。作ったもの（HTML・SVG・画像など）や、' +
      '起動した開発サーバーを作者に見せるときは、出来上がった時点でこれを呼んで開くこと。' +
      '開けるのは localhost・127.0.0.1 の開発サーバーと、作業フォルダの中のファイル（絶対パスで渡す）。' +
      '開発サーバーは 127.0.0.1 で待ち受けさせること（0.0.0.0 や --host は使わない）。',
    inputSchema: {
      target: z.string().describe('URL（http://localhost:5173 など）か、ファイルの絶対パス'),
    },
  },
  async ({ target }) => preview('open', { target }, (r) => [{ type: 'text', text: `開きました：${stateText(r)}` }]),
);

server.registerTool(
  'preview_screenshot',
  {
    description:
      'ブラウザペインに映っている画面を画像で見る。作ったものの見た目を確かめるとき、操作の結果を確かめるときに使う。',
    inputSchema: {},
  },
  async () => preview('screenshot', {}, shotContent),
);

server.registerTool(
  'preview_click',
  {
    description: 'ブラウザペインのページをクリックする。CSS セレクタか、preview_screenshot の画像の座標（x, y）で指す。',
    inputSchema: {
      selector: z.string().optional().describe('クリックする要素の CSS セレクタ'),
      x: z.number().optional().describe('スクリーンショットの画像の x 座標'),
      y: z.number().optional().describe('スクリーンショットの画像の y 座標'),
    },
  },
  async (input) => preview('click', input, (r) => [{ type: 'text', text: String(r) }]),
);

server.registerTool(
  'preview_type',
  {
    description: 'ブラウザペインのページに文字を入力する。selector を渡すとその入力欄に、渡さなければいま選ばれている所に入れる。',
    inputSchema: {
      text: z.string().describe('入力する文字'),
      selector: z.string().optional().describe('入力欄の CSS セレクタ'),
      submit: z.boolean().optional().describe('入力のあとに Enter を押す'),
    },
  },
  async (input) => preview('type', input, (r) => [{ type: 'text', text: String(r) }]),
);

server.registerTool(
  'preview_key',
  {
    description: 'ブラウザペインでキーを押す（Enter・Tab・Escape・ArrowDown・Backspace など）。',
    inputSchema: { key: z.string().describe('キーの名前') },
  },
  async (input) => preview('key', input, (r) => [{ type: 'text', text: String(r) }]),
);

server.registerTool(
  'preview_scroll',
  {
    description: 'ブラウザペインのページをスクロールする。dy が正なら下へ（px）。',
    inputSchema: {
      dy: z.number().describe('縦のスクロール量（px、下が正）'),
      x: z.number().optional().describe('スクロールする場所の x 座標（省略時は中央）'),
      y: z.number().optional().describe('スクロールする場所の y 座標（省略時は中央）'),
    },
  },
  async (input) => preview('scroll', input, (r) => [{ type: 'text', text: String(r) }]),
);

server.registerTool(
  'preview_read_text',
  {
    description: 'ブラウザペインのページに表示されている文字を読む（画像より軽い。文言の確認に使う）。',
    inputSchema: {},
  },
  async () => preview('text', {}, (r) => [{ type: 'text', text: String(r) || '（文字がありません）' }]),
);

server.registerTool(
  'preview_console',
  {
    description: 'ブラウザペインのページのコンソールの出力（エラー・警告など）を読む。動かないときの原因を調べるときに使う。',
    inputSchema: {
      errorsOnly: z.boolean().optional().describe('エラーと警告だけにする'),
      clear: z.boolean().optional().describe('読んだあとに消す'),
    },
  },
  async (input) =>
    preview('console', input, (r) => {
      const list = r as PreviewConsoleEntry[];
      const text = list.length
        ? list.map((e) => `[${e.level}] ${e.text}${e.source ? `（${e.source}:${e.line ?? ''}）` : ''}`).join('\n')
        : '（コンソールの出力はありません）';
      return [{ type: 'text', text }];
    }),
);

// まとめた JavaScript（CommonJS）でも動くように、最上位の await は使わない
server.connect(new StdioServerTransport()).catch((err: unknown) => {
  console.error('MCP サーバー iolite を起動できませんでした', err);
  process.exit(1);
});
