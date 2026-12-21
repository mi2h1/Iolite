/**
 * ブラウザペインを操作するための、Iolite 本体（Electron のメイン）と MCP サーバー iolite のあいだの約束ごと。
 * 端末の中だけの通り道（Windows は名前付きパイプ、Mac・Linux は Unix ソケット）で、1行に1つの JSON をやりとりする。
 * 合言葉（token）が合わない求めは断る。合言葉は起動のたびに作り直し、セーブデータには入れない。
 */
import { createConnection } from 'node:net';

/** ブラウザペインの道具（エージェントからは mcp__iolite__<名前> に見える） */
export const PREVIEW_TOOL_NAMES = [
  'preview_open',
  'preview_screenshot',
  'preview_click',
  'preview_type',
  'preview_key',
  'preview_scroll',
  'preview_read_text',
  'preview_console',
] as const;

export const PREVIEW_TOOLS: string[] = PREVIEW_TOOL_NAMES.map((n) => `mcp__iolite__${n}`);

export type PreviewMethod =
  | 'open'
  | 'state'
  | 'screenshot'
  | 'click'
  | 'type'
  | 'key'
  | 'scroll'
  | 'text'
  | 'console'
  | 'reload'
  | 'back';

export interface PreviewRequest {
  token: string;
  id: number;
  method: PreviewMethod;
  params?: Record<string, unknown>;
}

export type PreviewResponse = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string };

/** ペインの今の様子 */
export interface PreviewState {
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

/** 画面の画像（座標はこの画像の px。クリックの位置にそのまま使える） */
export interface PreviewShot {
  mimeType: 'image/png' | 'image/jpeg';
  data: string;
  width: number;
  height: number;
}

export interface PreviewConsoleEntry {
  level: 'log' | 'info' | 'warning' | 'error';
  text: string;
  source?: string;
  line?: number;
}

/** 環境変数から通り道と合言葉を読む（なければ undefined：Iolite の外で動いている） */
export function previewEndpointFromEnv(env: NodeJS.ProcessEnv): { address: string; token: string } | undefined {
  const address = env['IOLITE_PREVIEW_SOCKET'];
  const token = env['IOLITE_PREVIEW_TOKEN'];
  return address && token ? { address, token } : undefined;
}

let nextId = 1;

/** 1つ求めて、答えを待つ（timeoutMs で打ち切る） */
export function callPreview(
  endpoint: { address: string; token: string },
  method: PreviewMethod,
  params: Record<string, unknown> = {},
  timeoutMs = 30_000,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    const socket = createConnection(endpoint.address);
    let buffer = '';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('ブラウザペインから返事がありません'));
    }, timeoutMs);
    const done = (fn: () => void) => {
      clearTimeout(timer);
      socket.end();
      fn();
    };
    socket.setEncoding('utf8');
    socket.on('connect', () => {
      socket.write(`${JSON.stringify({ token: endpoint.token, id, method, params } satisfies PreviewRequest)}\n`);
    });
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      const newline = buffer.indexOf('\n');
      if (newline < 0) return;
      try {
        const res = JSON.parse(buffer.slice(0, newline)) as PreviewResponse;
        done(() => (res.ok ? resolve(res.result) : reject(new Error(res.error))));
      } catch {
        done(() => reject(new Error('ブラウザペインの返事を読めませんでした')));
      }
    });
    socket.on('error', (err) => done(() => reject(new Error(`Iolite につながりません：${err.message}`))));
  });
}
