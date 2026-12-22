/**
 * スレッドどうしのやりとり（list_threads・read_thread・ask_thread）のための、
 * Iolite 本体（エンジンを持つ Electron のメイン）と MCP サーバー iolite のあいだの約束ごと。
 * ブラウザペインと同じく、端末の中だけの通り道（名前付きパイプ・Unix ソケット）で 1行に1つの JSON をやりとりし、
 * 起動のたびに作る合言葉（token）が合わない求めは断る。
 */
import { createConnection } from 'node:net';

export const THREAD_TOOLS = ['mcp__iolite__list_threads', 'mcp__iolite__read_thread', 'mcp__iolite__ask_thread'];

export type BridgeMethod = 'listThreads' | 'readThread' | 'askThread' | 'proposeRule' | 'readProjectNotes';

export interface BridgeRequest {
  token: string;
  id: number;
  method: BridgeMethod;
  /** 呼んだスレッドの ID */
  from: string;
  params?: Record<string, unknown>;
}

export interface BridgeResponse {
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
}

export interface BridgeEndpoint {
  address: string;
  token: string;
}

export function bridgeEndpointFromEnv(env: NodeJS.ProcessEnv): BridgeEndpoint | undefined {
  const address = env['IOLITE_BRIDGE_SOCKET'];
  const token = env['IOLITE_BRIDGE_TOKEN'];
  return address && token ? { address, token } : undefined;
}

let nextId = 1;

/** Iolite 本体に求めを送り、返事を待つ（ほかのスレッドへの質問は長くかかるので、待つ時間は呼ぶ側で決める） */
export function callBridge(
  endpoint: BridgeEndpoint,
  from: string,
  method: BridgeMethod,
  params: Record<string, unknown>,
  timeoutMs: number,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    const socket = createConnection(endpoint.address);
    let buffer = '';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('Iolite から返事がありません'));
    }, timeoutMs);
    const done = (fn: () => void) => {
      clearTimeout(timer);
      socket.end();
      fn();
    };
    socket.setEncoding('utf8');
    socket.on('connect', () => {
      socket.write(`${JSON.stringify({ token: endpoint.token, id, method, from, params } satisfies BridgeRequest)}\n`);
    });
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      const newline = buffer.indexOf('\n');
      if (newline < 0) return;
      try {
        const res = JSON.parse(buffer.slice(0, newline)) as BridgeResponse;
        done(() => (res.ok ? resolve(res.result) : reject(new Error(res.error))));
      } catch {
        done(() => reject(new Error('Iolite の返事を読めませんでした')));
      }
    });
    socket.on('error', (err) => done(() => reject(new Error(`Iolite につながりません：${err.message}`))));
  });
}
