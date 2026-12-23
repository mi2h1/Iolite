/**
 * MCP サーバー iolite から、スレッドどうしのやりとり（一覧・読む・聞く）の求めを受ける通り道。
 * 端末の中だけ（名前付きパイプ・Unix ソケット）で待ち受け、起動のたびに作る合言葉で確かめる。
 */
import type { EngineHost } from '@iolite/engine';
import type { BridgeMethod, BridgeRequest, BridgeResponse } from '@iolite/mcp-iolite/bridge-protocol';
import { randomBytes } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import path from 'node:path';

export type BridgeHandler = (method: BridgeMethod, from: string, params: Record<string, unknown>) => Promise<unknown>;

const METHODS: readonly BridgeMethod[] = ['listThreads', 'readThread', 'askThread', 'proposeRule', 'readProjectNotes'];

export class ThreadBridge {
  readonly #token = randomBytes(32).toString('hex');
  readonly #handler: BridgeHandler;
  #address = '';
  #server: Server | undefined;

  constructor(handler: BridgeHandler) {
    this.#handler = handler;
  }

  /** MCP サーバーに渡す環境変数 */
  get env(): Record<string, string> {
    return { IOLITE_BRIDGE_SOCKET: this.#address, IOLITE_BRIDGE_TOKEN: this.#token };
  }

  async listen(runtimeDir: string): Promise<void> {
    const name = `iolite-threads-${process.pid}-${randomBytes(6).toString('hex')}`;
    this.#address = process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : path.join(runtimeDir, `${name}.sock`);
    if (process.platform !== 'win32') await rm(this.#address, { force: true });
    this.#server = createServer((socket) => {
      socket.setEncoding('utf8');
      let buffer = '';
      socket.on('data', (chunk: string) => {
        buffer += chunk;
        let newline: number;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          void this.#handle(line).then((res) => {
            if (!socket.destroyed) socket.write(`${JSON.stringify(res)}\n`);
          });
        }
      });
      socket.on('error', () => undefined);
    });
    await new Promise<void>((resolve, reject) => {
      this.#server!.once('error', reject);
      this.#server!.listen(this.#address, () => resolve());
    });
  }

  close(): void {
    this.#server?.close();
  }

  async #handle(line: string): Promise<BridgeResponse> {
    let req: BridgeRequest;
    try {
      req = JSON.parse(line) as BridgeRequest;
    } catch {
      return { id: 0, ok: false, error: '求めを読めませんでした' };
    }
    if (req.token !== this.#token) return { id: req.id ?? 0, ok: false, error: '合言葉が違います' };
    if (!METHODS.includes(req.method) || typeof req.from !== 'string') {
      return { id: req.id ?? 0, ok: false, error: '知らない求めです' };
    }
    try {
      return { id: req.id, ok: true, result: await this.#handler(req.method, req.from, req.params ?? {}) };
    } catch (err) {
      return { id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
}

/** スレッドどうしのやりとりの求めを、エンジンにつなぐ */
export function engineBridgeHandler(engine: () => EngineHost): BridgeHandler {
  const text = (v: unknown) => (typeof v === 'string' ? v : '');
  return async (method, from, params) => {
    const h = engine();
    switch (method) {
      case 'listThreads':
        return h.listAllThreads();
      case 'readThread':
        return h.readThread(text(params['threadId']), { last: typeof params['last'] === 'number' ? params['last'] : undefined });
      case 'readProjectNotes':
        return h.readProjectNotes(from, text(params['query']));
      case 'proposeRule':
        return h.proposeRule(from, {
          scope: params['scope'] === 'common' ? 'common' : 'project',
          rule: text(params['rule']),
          ...(text(params['replaces']) ? { replaces: text(params['replaces']) } : {}),
          ...(text(params['reason']) ? { reason: text(params['reason']) } : {}),
        });
      default:
        return h.askThread(from, text(params['threadId']), text(params['question']));
    }
  };
}
