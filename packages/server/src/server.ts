/**
 * エンジンを、画面のないサーバーとして動かす。
 * 待ち受けるのは 127.0.0.1 か Tailscale のアドレスだけ。求めはすべて合言葉で確かめる。
 */
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { Attachment, EngineHost } from '@iolite/engine';
import { isSafeAddress, isSafeHostname } from './address.ts';
import { CHANGES_PROJECTS, CHANGES_THREADS, createEngineApi, str, toDecision } from './api.ts';
import { EventHub } from './hub.ts';
import { PROTOCOL_VERSION, type RpcRequest, type RpcResponse } from './protocol.ts';

/** 1回の求めで待つ長さ。終わらなければ pending を返し、聞き直してもらう */
const WAIT_MS = 20_000;
/** 終わった結果を取っておく長さ */
const KEEP_MS = 10 * 60_000;
const PING_MS = 15_000;
const MAX_BODY = 80 * 1024 * 1024;
/** 受け取りが遅い端末は、たまりすぎたら切る（つなぎ直せば続きから届く） */
const MAX_BACKLOG = 32 * 1024 * 1024;
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;

export interface EngineServerOptions {
  host: EngineHost;
  /** 端末が示す合言葉 */
  token: string;
  /** 画面に出すサーバーの名前 */
  name: string;
  address: string;
  port: number;
  /** 受け取った添付を一時的に置く場所 */
  runtimeDir: string;
  waitMs?: number;
}

type Outcome = Extract<RpcResponse, { state: 'done' | 'failed' }>;

export class EngineServer {
  readonly hub = new EventHub(randomUUID());
  readonly #opts: EngineServerOptions;
  readonly #api: Record<string, (args: readonly unknown[]) => unknown>;
  readonly #tokenHash: Buffer;
  readonly #jobs = new Map<string, Promise<Outcome>>();
  readonly #streams = new Set<ServerResponse>();
  #server: Server | undefined;
  #off: (() => void)[] = [];

  constructor(options: EngineServerOptions) {
    if (options.token.length < 32) throw new Error('合言葉が短すぎます（32文字以上）');
    this.#opts = options;
    this.#tokenHash = sha256(options.token);
    this.#api = createEngineApi(() => options.host);
  }

  async listen(): Promise<{ address: string; port: number }> {
    const { address, port, host } = this.#opts;
    if (!isSafeAddress(address)) {
      throw new Error(`${address} では待ち受けません。127.0.0.1 か Tailscale のアドレス（100.64.0.0/10）を指定してください`);
    }
    this.#off = [
      host.on((event) => this.hub.thread(event)),
      host.onProject((event) => this.hub.publish({ kind: 'project', event })),
    ];
    const server = createServer((req, res) => {
      this.#handle(req, res).catch((err: unknown) => {
        if (!res.headersSent) reply(res, 500, { error: messageOf(err) });
        else res.destroy();
      });
    });
    this.#server = server;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, address, resolve);
    });
    return { address, port: (server.address() as AddressInfo).port };
  }

  async close(): Promise<void> {
    for (const off of this.#off) off();
    for (const res of this.#streams) res.end();
    const server = this.#server;
    if (!server) return;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }

  async #handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // ふつうのブラウザのページからは受け付けない（開いたページが勝手につなぐのを防ぐ）
    const hostname = hostnameOf(req.headers.host);
    if (req.headers.origin !== undefined || !hostname || !isSafeHostname(hostname)) return reply(res, 403, { error: '受け付けない接続元です' });
    const sent = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
    if (!timingSafeEqual(sha256(sent), this.#tokenHash)) return reply(res, 401, { error: '合言葉が違います' });

    const url = new URL(req.url ?? '/', 'http://server');
    if (req.method === 'GET' && url.pathname === '/info') {
      return reply(res, 200, { version: PROTOCOL_VERSION, name: this.#opts.name, instance: this.hub.instance });
    }
    if (req.method === 'GET' && url.pathname === '/events') return this.#events(url, res);
    if (req.method === 'POST' && url.pathname === '/rpc') return this.#rpc(req, res);
    reply(res, 404, { error: '知らない求めです' });
  }

  #events(url: URL, res: ServerResponse): void {
    const client = url.searchParams.get('client');
    if (!client) return reply(res, 400, { error: 'client がありません' });
    const after = Number(url.searchParams.get('after') ?? Number.NaN);
    res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' });
    const write = (line: string) => {
      if (res.writableLength > MAX_BACKLOG) res.destroy();
      else res.write(line);
    };
    const off = this.hub.subscribe(
      { client, write },
      {
        hello: { version: PROTOCOL_VERSION, name: this.#opts.name },
        ...(Number.isInteger(after) ? { after } : {}),
        instance: url.searchParams.get('instance') ?? undefined,
      },
    );
    const ping = setInterval(() => write(`${JSON.stringify({ seq: 0, data: { kind: 'ping' } })}\n`), PING_MS);
    this.#streams.add(res);
    res.on('error', () => undefined);
    res.on('close', () => {
      clearInterval(ping);
      off();
      this.#streams.delete(res);
    });
  }

  async #rpc(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = parseRequest(await readBody(req));
    if (!body) return reply(res, 400, { error: '求めを読めませんでした' });
    const key = `${body.client}:${body.id}`;
    let job = this.#jobs.get(key);
    if (!job) {
      // 前の起動のときの求めなら、もう実行されたかもしれないので、やり直さない
      if (body.instance && body.instance !== this.hub.instance) return reply(res, 200, { state: 'lost' } satisfies RpcResponse);
      job = this.#run(body).then(
        (result): Outcome => ({ state: 'done', result }),
        (err: unknown): Outcome => ({ state: 'failed', error: messageOf(err) }),
      );
      this.#jobs.set(key, job);
      void job.then(() => setTimeout(() => this.#jobs.delete(key), KEEP_MS).unref());
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<RpcResponse>((resolve) => {
      timer = setTimeout(() => resolve({ state: 'pending' }), this.#opts.waitMs ?? WAIT_MS);
    });
    const outcome = await Promise.race([job, timeout]);
    clearTimeout(timer);
    reply(res, 200, outcome);
  }

  async #run({ client, method, args }: RpcRequest): Promise<unknown> {
    const { host } = this.#opts;
    if (method === 'send') return this.#send(client, args);
    if (method === 'openThread') {
      const project = await host.getProject(str(args[0], 'projectId'));
      const threadId = str(args[1], 'threadId');
      const row = (await host.listThreads(project)).find((t) => t.id === threadId);
      const entries = await host.loadHistory(project, threadId);
      this.hub.resync(client, project.id, threadId, entries, row?.plan);
      return true;
    }
    const call = Object.hasOwn(this.#api, method) ? this.#api[method] : undefined;
    if (!call) throw new Error('知らない求めです（アプリとサーバーの版が違うかもしれません）');

    if (method === 'respondPermission') {
      const threadId = str(args[0], 'threadId');
      const requestId = str(args[1], 'requestId');
      if (this.hub.isAnswered(threadId, requestId)) throw new Error('ほかの端末で、すでに答えています');
      await call(args);
      const decision = toDecision(args[2])!;
      const { behavior } = decision;
      const answers = decision.behavior === 'allow' ? decision.answers : undefined;
      const projectId = host.projectOf(threadId);
      if (projectId) this.hub.thread({ projectId, threadId, event: { type: 'permission_answered', requestId, behavior, ...(answers ? { answers } : {}) } });
      return undefined;
    }

    const result = await call(args);
    // ほかの端末の一覧も新しくする
    if (CHANGES_THREADS.has(method)) this.#notify(client, str(args[0], 'projectId'), 'threads_changed');
    if (CHANGES_PROJECTS.has(method)) {
      this.#notify(client, 'inbox', 'projects_changed');
      this.#notify(client, 'inbox', 'threads_changed');
    }
    return result;
  }

  #notify(origin: string, projectId: string, type: 'threads_changed' | 'projects_changed'): void {
    this.hub.publish({ kind: 'project', event: { projectId, event: { type } }, origin }, { origin });
  }

  async #send(client: string, args: readonly unknown[]): Promise<void> {
    const { host } = this.#opts;
    const project = await host.getProject(str(args[0], 'projectId'));
    const threadId = str(args[1], 'threadId');
    const text = typeof args[2] === 'string' ? args[2] : '';
    const { attachments, dir } = await this.#place(args[3]);
    if (!text && attachments.length === 0) throw new Error('発言が空です');
    try {
      // 返答の途中の追記は、エンジンが「待ち」として全端末に知らせるので、ここでは出さない
      const adding = this.hub.isBusy(threadId);
      const sending = host.send(project, threadId, text, attachments);
      if (!adding) {
        const names = attachments.map((a) => a.name);
        this.hub.thread(
          { projectId: project.id, threadId, event: { type: 'user_message', text, ...(names.length ? { attachments: names } : {}) } },
          { origin: client },
        );
      }
      await sending;
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  }

  /** 送られてきた添付を一時フォルダに置く（ファイル名は使わず、番号で置く） */
  async #place(value: unknown): Promise<{ attachments: Attachment[]; dir?: string }> {
    if (!Array.isArray(value) || value.length === 0) return { attachments: [] };
    const dir = path.join(this.#opts.runtimeDir, 'uploads', randomUUID());
    await mkdir(dir, { recursive: true });
    const attachments: Attachment[] = [];
    for (const [i, raw] of value.entries()) {
      const a = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
      if (typeof a['data'] !== 'string') throw new Error('添付の中身が正しくありません');
      const mediaType = IMAGE_TYPES.find((t) => t === a['mediaType']);
      const kind = a['kind'] === 'image' && mediaType ? 'image' : 'file';
      const file = path.join(dir, String(i));
      await writeFile(file, Buffer.from(a['data'], 'base64'));
      attachments.push({ kind, name: path.basename(str(a['name'], 'name')), path: file, ...(kind === 'image' ? { mediaType } : {}) });
    }
    return { attachments, dir };
  }
}

const sha256 = (text: string) => createHash('sha256').update(text).digest();
const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

function hostnameOf(host: string | undefined): string | undefined {
  try {
    return new URL(`http://${host}`).hostname;
  } catch {
    return undefined;
  }
}

function reply(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.byteLength;
    if (size > MAX_BODY) throw new Error('送る内容が大きすぎます');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function parseRequest(text: string): RpcRequest | undefined {
  try {
    const v = JSON.parse(text) as Record<string, unknown>;
    if (typeof v['id'] !== 'string' || typeof v['client'] !== 'string' || typeof v['method'] !== 'string' || !Array.isArray(v['args'])) return undefined;
    return {
      id: v['id'],
      client: v['client'],
      method: v['method'],
      args: v['args'],
      ...(typeof v['instance'] === 'string' ? { instance: v['instance'] } : {}),
    };
  } catch {
    return undefined;
  }
}
