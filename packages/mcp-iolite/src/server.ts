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
import { contextFromEnv, readThreadLog, type ToolResult, updatePlan, writeHandover } from './handlers.ts';
import {
  callPreview,
  type PreviewConsoleEntry,
  previewEndpointFromEnv,
  type PreviewMethod,
  type PreviewNetworkEntry,
  type PreviewPaneState,
  type PreviewShot,
  type PreviewState,
} from './preview-protocol.ts';
import { type BridgeMethod, bridgeEndpointFromEnv, callBridge } from './bridge-protocol.ts';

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
      '変わった項目だけを渡す。全体で約3,000字以内（短く書けるなら短く）。Iolite から頼まれたとき、またはタスクの区切りで呼ぶ。',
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

server.registerTool(
  'update_plan',
  {
    description:
      '作業のやることリストを立てる・進める（作者の画面に、進み具合として出る）。' +
      '2手以上の作業になるときは、始める前に items で手順を立て、1つ終わるたびに advance で進める。' +
      '短い文で、何をするかが分かるように書く。1手で終わる作業や、質問への答えだけのときは使わない。',
    inputSchema: {
      items: z
        .array(
          z.object({
            content: z.string().describe('手順（短い文）'),
            status: z.enum(['pending', 'in_progress', 'completed']).optional().describe('既定は pending'),
          }),
        )
        .optional()
        .describe('手順の全体（渡すと置き換える）'),
      advance: z.boolean().optional().describe('進行中の手順を完了にして、次を進行中にする'),
      done: z.array(z.number().int().positive()).optional().describe('この番号（1から）の手順を完了にする'),
      start: z.number().int().positive().optional().describe('この番号（1から）の手順を進行中にする'),
    },
  },
  async (input) => asContent(await updatePlan(ctx, input)),
);

const VISUAL_LIMIT = 80_000;

server.registerTool(
  'show_visual',
  {
    description:
      '図・デザイン案・グラフ・画面の見本などを、会話の中にそのまま見せる。HTML（SVG も可）を渡すと、作者の画面に出る。' +
      'デザインを何案か頼まれたら、1回の呼び出しに全部の案を並べ、A・B・C と名前を付けて見比べられるようにする。文章で足りるものには使わない。\n' +
      '- html には body の中身だけを書く（<style> と <script> は書いてよい）。会話の幅は約 720px、狭い画面では 350px ほど。作者は拡大して見ることもできる\n' +
      '- 外部の画像・フォント・ライブラリは読み込めず、通信もできない。画像は SVG か data: で書く。絵文字は使わない\n' +
      '- アプリの明暗のテーマが CSS 変数で使える：--bg --surface --raised --border --text --text-2 --muted --accent --accent-soft --accent-text --ok --warn --danger --font --mono。' +
      '図や説明にはこれを使う。作っているサイトの見本なら、そのサイトの色を直接書く\n' +
      '- 高さは中身に合わせて伸びるので、100vh や固定の高さの枠は使わない\n' +
      '- ボタンに onclick="sendPrompt(\'A案で進めて\')" と書くと、押したときに作者の入力欄へその文が入る（送るのは作者）。案を選んでもらうときに付ける\n' +
      '出したあとは、各案の違いとおすすめを文章でも短く書く（あとで読み返すときのため）。',
    inputSchema: {
      title: z.string().max(80).describe('短い題（例：左パネルのツリー 3案）'),
      html: z.string().min(1).max(VISUAL_LIMIT).describe(`見せる中身の HTML（${VISUAL_LIMIT.toLocaleString()} 字まで）`),
    },
  },
  // 映すのは画面の側（道具の呼び出しを見て出す）。ここでは受け取ったことだけを返す
  () => ({ content: [{ type: 'text' as const, text: '作者の画面に出しました' }] }),
);

// ---- ほかのスレッドとのやりとり ----

const bridgeEndpoint = bridgeEndpointFromEnv(process.env);
const selfThreadId = process.env['IOLITE_THREAD_ID'] ?? '';

/** Iolite 本体に求めて、答えを文にする */
async function bridge(method: BridgeMethod, params: Record<string, unknown>, timeoutMs: number, format: (r: unknown) => string) {
  const fail = (text: string) => ({ content: [{ type: 'text' as const, text }], isError: true });
  if (!bridgeEndpoint) return fail('ほかのスレッドとのやりとりは、Iolite のアプリの中でだけ使えます');
  try {
    const result = await callBridge(bridgeEndpoint, selfThreadId, method, params, timeoutMs);
    return { content: [{ type: 'text' as const, text: format(result) }], isError: false };
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
}

server.registerTool(
  'list_threads',
  {
    description:
      'Iolite のほかのスレッド（全プロジェクト・アイデア）の一覧。ID・タイトル・プロジェクト・いまの状況・最終更新・返答中かが分かる。' +
      'read_thread・ask_thread の相手を探すのに使う。',
    inputSchema: {},
  },
  async () =>
    bridge('listThreads', {}, 60_000, (r) => {
      const rows = r as {
        id: string;
        title: string;
        project: string;
        parentId?: string;
        now?: string;
        updatedAt?: string;
        busy: boolean;
      }[];
      const others = rows.filter((t) => t.id !== selfThreadId);
      if (others.length === 0) return 'ほかのスレッドはありません';
      return others
        .map(
          (t) =>
            `- ${t.id}：「${t.title}」（${t.project}）${t.parentId ? ` 親 ${t.parentId}` : ''}${t.busy ? '［返答中］' : ''}` +
            `${t.updatedAt ? ` 最終更新 ${t.updatedAt}` : ''}` +
            (t.now ? `\n  いま：${t.now}` : ''),
        )
        .join('\n');
    }),
);

server.registerTool(
  'read_thread',
  {
    description:
      'ほかのスレッドの要約・やることリスト・最近の会話を読む（相手のスレッドは変わらない。相手のトークンも使わない）。' +
      '相手が何を決めたか・どこまで進んだかを知るだけなら、ask_thread より先にこれを使う。' +
      'まずは要約と直近の数往復（last を小さめ）で足りるか確かめる。ID は list_threads で調べる。',
    inputSchema: {
      threadId: z.string().describe('相手のスレッドの ID（t-…）'),
      last: z.number().int().positive().max(30).optional().describe('最近の会話を何往復読むか（既定 5）'),
    },
  },
  async (input) => bridge('readThread', input, 60_000, (r) => String(r)),
);

server.registerTool(
  'ask_thread',
  {
    description:
      'ほかのスレッドに質問を送り、その答えを受け取る。相手のセッションが閉じていれば Iolite が起動する。' +
      'やりとりは相手のスレッドの会話にも残る。相手は答えるだけで、この問い合わせのためにファイルは変えない。' +
      '相手のトークンも使うので、読むだけで分かることは read_thread を使う。' +
      '聞くときは、必要なことをまとめて1回で伝える（背景・聞きたいこと・期待する答えの形を短く）。往復は最小限にする。' +
      '相手が返答中のときは断られる。',
    inputSchema: {
      threadId: z.string().describe('相手のスレッドの ID（t-…）'),
      question: z.string().describe('質問（相手はこれまでの会話を知らないので、背景も短く書く）'),
    },
  },
  // 相手が調べて答えるまで待つ（長くても 20 分）
  async (input) => bridge('askThread', input, 20 * 60_000, (r) => String(r)),
);

server.registerTool(
  'propose_rule',
  {
    description:
      '決まりの追加を作者に提案する。作者が画面で OK すると入り、以降のすべてのセッションに渡される。' +
      '使うのは、作者が「決まりにして」と言ったときか、スレッドをまたいで守るべきことが会話の中で決まったときだけ。' +
      '一時的なこと、このスレッドだけのこと（要約に書く）、コードや AGENTS.md を見れば分かることは提案しない。秘密情報は書かない。',
    inputSchema: {
      scope: z.enum(['common', 'project']).describe('common：どのプロジェクトでも変わらないこと／project：このプロジェクト全体に関わること'),
      rule: z.string().describe('決まり1つ。1文で、短く具体的に'),
      replaces: z.string().optional().describe('いまの決まりを置き換えるなら、その行をそのまま'),
      reason: z.string().optional().describe('提案する理由（1文。作者が判断するため）'),
    },
  },
  async (input) => bridge('proposeRule', input, 60_000, (r) => String(r)),
);

server.registerTool(
  'read_project_notes',
  {
    description:
      'プロジェクトの資料（過去のメモ・経緯・手順）を読む。引き継ぎの「資料」に見出しがある。' +
      '見出しの名前か、探したい言葉を渡す。関わる作業をするときだけ、必要な見出しを読む。',
    inputSchema: { query: z.string().describe('見出しの名前、または探す言葉') },
  },
  async (input) => bridge('readProjectNotes', input, 60_000, (r) => String(r)),
);

// ---- ブラウザペイン（Iolite の右のパネル） ----

const previewEndpoint = previewEndpointFromEnv(process.env);

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

const fail = (text: string) => ({ content: [{ type: 'text' as const, text }] as Content[], isError: true });
const textOf = (r: unknown): Content[] => [{ type: 'text', text: typeof r === 'string' ? r : JSON.stringify(r, null, 2) }];

/** ペインに求めて、答えを中身に変える */
async function preview(method: PreviewMethod, params: Record<string, unknown>, format: (result: unknown) => Content[] = textOf) {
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

const paneText = (r: unknown): Content[] => {
  const s = r as PreviewPaneState;
  const tabs = s.tabs.length
    ? s.tabs.map((t) => `${t.active ? '＊' : '　'}${t.id}：${t.title || '（題名なし）'} — ${t.url || '（空）'}`).join('\n')
    : '（タブはありません）';
  return [{ type: 'text', text: `${tabs}\n画面の大きさ：${s.preset}${s.colorScheme ? `・${s.colorScheme}` : ''}` }];
};

const shotContent = (r: unknown): Content[] => {
  const shot = r as PreviewShot;
  return [
    { type: 'image', data: shot.data, mimeType: shot.mimeType },
    { type: 'text', text: shot.note ?? `画面の大きさ ${shot.width}×${shot.height}（クリックの座標はこの画像の px）` },
  ];
};

/** 要素の指し方（ref が第一。なければ CSS セレクタか、スクリーンショットの座標） */
const pointer = {
  ref: z.string().optional().describe('preview_read_page・preview_find で得た要素の番号（ref_N）'),
  selector: z.string().optional().describe('CSS セレクタ'),
  x: z.number().optional().describe('全体の preview_screenshot の画像の x 座標'),
  y: z.number().optional().describe('全体の preview_screenshot の画像の y 座標'),
};

server.registerTool(
  'preview_open',
  {
    description:
      'Iolite のブラウザペインでページを開く。作ったもの（HTML・SVG・画像など）や、起動した開発サーバーは、' +
      '出来上がった時点でこれを呼んで開き、確認に使うこと。ペインは裏で動き、作者の画面では勝手に開かない（閉じたままでも、' +
      'スクリーンショットやクリックはすべて使える）。見てほしいときは、ブラウザのボタンで見られると一言添える。' +
      '開けるのは localhost・127.0.0.1 の開発サーバーと、作業フォルダの中のファイル（絶対パスで渡す）。' +
      '開発サーバーは 127.0.0.1 で待ち受けさせ、裏で動かすこと（0.0.0.0 や --host は使わない）。',
    inputSchema: {
      target: z.string().describe('URL（http://localhost:5173 など）か、ファイルの絶対パス'),
      newTab: z.boolean().optional().describe('新しいタブで開く（複数の案を並べて見せるときなど）'),
    },
  },
  async (input) => preview('open', input, (r) => [{ type: 'text', text: `開きました：${stateText(r)}` }]),
);

server.registerTool(
  'preview_tabs',
  {
    description: 'ブラウザペインのタブを一覧・新規・切り替え・閉じる。ほかの道具は、いま選んでいるタブに対して動く。',
    inputSchema: {
      action: z.enum(['list', 'new', 'select', 'close']).describe('list：一覧／new：新しいタブ／select：切り替え／close：閉じる'),
      tabId: z.string().optional().describe('select・close するタブ（一覧の tab-N）。close で省くといまのタブ'),
      url: z.string().optional().describe('new のときに開く URL・ファイルの絶対パス'),
    },
  },
  async (input) => preview('tabs', input, paneText),
);

server.registerTool(
  'preview_screenshot',
  {
    description:
      'ブラウザペインに映っている画面を画像で見る。見た目の確認や、操作の結果の確認に使う。' +
      'region で一部を細かく、scale で縮めて見られる（そのときの画像の座標はクリックに使えない）。',
    inputSchema: {
      region: z
        .array(z.number())
        .length(4)
        .optional()
        .describe('[x0, y0, x1, y1]：全体の画像の px で、細かく見たい範囲'),
      scale: z.number().min(0.1).max(1).optional().describe('縮める割合（0.1〜1）'),
    },
  },
  async (input) => preview('screenshot', input, shotContent),
);

server.registerTool(
  'preview_read_page',
  {
    description:
      'ブラウザペインのページの構造を読む。要素ごとに役割・名前・番号（ref_N）が並び、その番号でクリックや入力ができる。' +
      '文言の確認だけなら preview_read_text が軽い。',
    inputSchema: {
      filter: z.enum(['interactive', 'all']).optional().describe('interactive：押せる・入力できる要素だけ／all：見出しや文も（既定）'),
      maxChars: z.number().int().positive().optional().describe('最大の文字数（既定 30000）'),
    },
  },
  async (input) => preview('readPage', input),
);

server.registerTool(
  'preview_find',
  {
    description: 'ブラウザペインのページで、役割・名前・id に文字を含む要素を探す（例：「送信」「login」）。番号（ref_N）が返る。',
    inputSchema: { query: z.string().describe('探す文字') },
  },
  async (input) => preview('find', input),
);

server.registerTool(
  'preview_click',
  {
    description: 'ブラウザペインのページをクリックする。ref・CSS セレクタ・スクリーンショットの座標のどれかで指す。右クリック・ダブルクリックもできる。',
    inputSchema: {
      ...pointer,
      button: z.enum(['left', 'right', 'middle']).optional().describe('押すボタン（既定は left）'),
      clicks: z.number().int().min(1).max(3).optional().describe('2 でダブルクリック、3 でトリプルクリック'),
      modifiers: z.string().optional().describe('押しながらクリックするキー（例：ctrl、shift、ctrl+shift）'),
    },
  },
  async (input) => preview('click', input),
);

server.registerTool(
  'preview_hover',
  {
    description: 'ブラウザペインのページの要素にマウスを乗せる（ホバーで出るメニューや説明を出す）。',
    inputSchema: pointer,
  },
  async (input) => preview('hover', input),
);

server.registerTool(
  'preview_drag',
  {
    description: 'ブラウザペインのページで、from から to へドラッグする。',
    inputSchema: {
      from: z.object(pointer).describe('ドラッグを始める所'),
      to: z.object(pointer).describe('ドラッグを終える所'),
    },
  },
  async (input) => preview('drag', input),
);

server.registerTool(
  'preview_type',
  {
    description: 'ブラウザペインのページに文字を入力する。ref・selector を渡すとその入力欄に、渡さなければいま選ばれている所に入れる。',
    inputSchema: {
      text: z.string().describe('入力する文字'),
      ref: pointer.ref,
      selector: pointer.selector,
      submit: z.boolean().optional().describe('入力のあとに Enter を押す'),
    },
  },
  async (input) => preview('type', input),
);

server.registerTool(
  'preview_key',
  {
    description:
      'ブラウザペインでキーを押す。Enter・Tab・Escape・ArrowDown・Backspace など。ctrl+a のような組み合わせや、' +
      '空白で区切った複数のキー（例："Tab Tab Enter"）も使える。',
    inputSchema: {
      keys: z.string().describe('押すキー'),
      repeat: z.number().int().min(1).max(100).optional().describe('くり返す回数'),
    },
  },
  async (input) => preview('key', input),
);

server.registerTool(
  'preview_form_input',
  {
    description: 'ブラウザペインのページの入力欄・選択肢・チェックボックスに値を入れる（入力のイベントも出す）。選択肢は値か表示の文字で選ぶ。',
    inputSchema: {
      ref: pointer.ref,
      selector: pointer.selector,
      value: z.union([z.string(), z.number(), z.boolean()]).describe('入れる値（チェックボックスは true・false）'),
    },
  },
  async (input) => preview('formInput', input),
);

server.registerTool(
  'preview_scroll',
  {
    description: 'ブラウザペインのページをスクロールする。dy が正なら下へ（px）。ref・selector だけを渡すと、その要素が見える所まで動かす。',
    inputSchema: {
      dy: z.number().optional().describe('縦のスクロール量（px、下が正）'),
      dx: z.number().optional().describe('横のスクロール量（px、右が正）'),
      ...pointer,
    },
  },
  async (input) => preview('scroll', input),
);

server.registerTool(
  'preview_wait',
  {
    description: 'ブラウザペインで待つ。秒数だけ、または文字が出るまで・消えるまで・URL が変わるまで（最長 30 秒）。',
    inputSchema: {
      seconds: z.number().min(0).max(30).optional().describe('待つ秒数（条件と一緒なら最長の時間）'),
      untilText: z.string().optional().describe('この文字が出るまで'),
      untilTextGone: z.string().optional().describe('この文字が消えるまで'),
      untilUrl: z.string().optional().describe('URL にこの文字が入るまで'),
    },
  },
  async (input) => preview('wait', input),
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
      pattern: z.string().optional().describe('この文字を含むものだけ'),
      limit: z.number().int().positive().optional().describe('最大の件数（既定 100）'),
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

server.registerTool(
  'preview_network',
  {
    description: 'ブラウザペインのページの通信（API の呼び出し・読み込み）の記録を読む。失敗した通信や、ステータスの確認に使う。',
    inputSchema: {
      urlPattern: z.string().optional().describe('URL にこの文字を含むものだけ'),
      limit: z.number().int().positive().optional().describe('最大の件数（既定 100）'),
      clear: z.boolean().optional().describe('読んだあとに消す'),
    },
  },
  async (input) =>
    preview('network', input, (r) => {
      const list = r as PreviewNetworkEntry[];
      const text = list.length
        ? list.map((e) => `${e.method} ${e.status ?? (e.failed ? '失敗' : '…')} ${e.url}${e.failed ? `（${e.failed}）` : ''}`).join('\n')
        : '（通信の記録はありません）';
      return [{ type: 'text', text }];
    }),
);

server.registerTool(
  'preview_eval',
  {
    description:
      'ブラウザペインのページで JavaScript を動かし、結果を返す（調べるため。値や状態の確認に使う）。' +
      '最後の式の値が返る。await も使える。ページを作り変える目的には使わない。',
    inputSchema: { code: z.string().describe('動かす JavaScript') },
  },
  async (input) => preview('eval', input),
);

server.registerTool(
  'preview_resize',
  {
    description: 'ブラウザペインの画面の大きさ（desktop・tablet・mobile）と、ダーク／ライト（auto で元に戻す）を変える。',
    inputSchema: {
      preset: z.enum(['desktop', 'tablet', 'mobile']).optional().describe('画面の大きさ'),
      colorScheme: z.enum(['light', 'dark', 'auto']).optional().describe('prefers-color-scheme'),
    },
  },
  async (input) => preview('resize', input, paneText),
);

// まとめた JavaScript（CommonJS）でも動くように、最上位の await は使わない
server.connect(new StdioServerTransport()).catch((err: unknown) => {
  console.error('MCP サーバー iolite を起動できませんでした', err);
  process.exit(1);
});
