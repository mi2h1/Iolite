/**
 * サーバーのエンジンにつなぐ側。求めを送り、知らせを受け取り続ける。
 * 回線が切れたら自動でつなぎ直し、切れていた間の知らせも続きから受け取る。
 * ブラウザでも動くように、Node だけの機能は使わない。
 */
import type { HostEvent, HostProjectEvent } from '@iolite/engine';
import { type Envelope, PROTOCOL_VERSION, type RpcRequest, type RpcResponse } from './protocol.ts';

export type ConnectionState =
  | { state: 'connecting'; message?: string }
  | { state: 'connected'; name: string }
  /** つなぎ直しても直らない（合言葉や版の違い）。設定を直してもらう */
  | { state: 'refused'; message: string };

export interface RemoteEngineOptions {
  url: string;
  token: string;
  onEvent(event: HostEvent): void;
  onProjectEvent(event: HostProjectEvent): void;
  onState(state: ConnectionState): void;
  /** 切れていた間の知らせを受け取れなかった（最初の接続も含む）。画面を読み直す */
  onReset(): void;
  /** 知らせがこれだけ届かなければ切れたとみなす */
  silentMs?: number;
}

/** つなぎ直しても直らない失敗 */
class RefusedError extends Error {}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** 接続先と合言葉が正しいか確かめ、サーバーの名前を返す */
export async function checkServer(url: string, token: string, signal: AbortSignal = AbortSignal.timeout(8000)): Promise<{ name: string }> {
  let res: Response;
  try {
    res = await fetch(`${url}/info`, { headers: { authorization: `Bearer ${token}` }, signal, redirect: 'error' });
  } catch {
    throw new Error('サーバーに接続できません。接続先と、サーバーが動いているかを確認してください');
  }
  if (res.status === 401) throw new RefusedError('合言葉が違います');
  if (!res.ok) throw new RefusedError(`サーバーが接続を断りました（${res.status}）`);
  const info = (await res.json()) as { version?: unknown; name?: unknown };
  if (info.version !== PROTOCOL_VERSION) throw new RefusedError('アプリとサーバーの版が違います。両方を最新にしてください');
  return { name: typeof info.name === 'string' ? info.name : 'サーバー' };
}

export class RemoteEngine {
  readonly #opts: RemoteEngineOptions;
  readonly #client = crypto.randomUUID();
  readonly #closed = new AbortController();
  #instance: string | undefined;
  #seq = 0;
  #count = 0;

  constructor(options: RemoteEngineOptions) {
    this.#opts = options;
  }

  start(): void {
    void this.#follow();
  }

  close(): void {
    this.#closed.abort();
  }

  /** エンジンの操作を呼ぶ。回線が切れても、同じ ID で聞き直して結果を受け取る */
  async call(method: string, args: readonly unknown[]): Promise<unknown> {
    const request: RpcRequest = {
      id: String(++this.#count),
      client: this.#client,
      method,
      args: [...args],
      ...(this.#instance ? { instance: this.#instance } : {}),
    };
    // undefined は JSON で消えるので null にする（「既定に戻す」などの意味を落とさない）
    const body = JSON.stringify(request, (_, v: unknown) => (v === undefined ? null : v));
    let failedSince: number | undefined;
    for (;;) {
      if (this.#closed.signal.aborted) throw new Error('サーバーとの接続を閉じました');
      let res: Response;
      try {
        res = await fetch(`${this.#opts.url}/rpc`, {
          method: 'POST',
          headers: { authorization: `Bearer ${this.#opts.token}`, 'content-type': 'application/json' },
          body,
          redirect: 'error',
          signal: AbortSignal.any([this.#closed.signal, AbortSignal.timeout(120_000)]),
        });
        if (!res.ok) {
          const error = ((await res.json().catch(() => ({}))) as { error?: unknown }).error;
          throw new RefusedError(typeof error === 'string' ? error : `サーバーのエラー（${res.status}）`);
        }
        const answer = (await res.json()) as RpcResponse;
        failedSince = undefined;
        if (answer.state === 'done') return answer.result;
        if (answer.state === 'failed') throw new RefusedError(answer.error);
        if (answer.state === 'lost') throw new RefusedError('サーバーが再起動したため、結果を確認できませんでした');
      } catch (err) {
        if (err instanceof RefusedError) throw new Error(err.message, { cause: err });
        // 発言などは回線が戻るまで待つ。読むだけのものは早めにあきらめる（つながったら画面が読み直す）
        failedSince ??= Date.now();
        if (Date.now() - failedSince > (method === 'send' ? 5 * 60_000 : 15_000)) {
          throw new Error('サーバーに接続できません', { cause: err });
        }
        await sleep(1000);
      }
    }
  }

  async #follow(): Promise<void> {
    let wait = 1000;
    this.#opts.onState({ state: 'connecting' });
    while (!this.#closed.signal.aborted) {
      try {
        await checkServer(this.#opts.url, this.#opts.token, AbortSignal.any([this.#closed.signal, AbortSignal.timeout(8000)]));
        await this.#stream(() => (wait = 1000));
        this.#opts.onState({ state: 'connecting', message: 'サーバーとの接続が切れました' });
      } catch (err) {
        if (this.#closed.signal.aborted) return;
        if (err instanceof RefusedError) {
          this.#opts.onState({ state: 'refused', message: err.message });
          // 直ることもある（サーバーの更新中など）ので、間を空けて試し続ける
          wait = 30_000;
        } else {
          this.#opts.onState({ state: 'connecting', message: err instanceof Error ? err.message : String(err) });
        }
      }
      await sleep(wait);
      wait = Math.min(wait * 2, 15_000);
    }
  }

  async #stream(onHello: () => void): Promise<void> {
    const stop = new AbortController();
    const query = new URLSearchParams({ client: this.#client });
    if (this.#instance) {
      query.set('instance', this.#instance);
      query.set('after', String(this.#seq));
    }
    let silent: ReturnType<typeof setTimeout> | undefined;
    const alive = () => {
      clearTimeout(silent);
      silent = setTimeout(() => stop.abort(), this.#opts.silentMs ?? 45_000);
    };
    alive();
    try {
      const res = await fetch(`${this.#opts.url}/events?${query}`, {
        headers: { authorization: `Bearer ${this.#opts.token}` },
        redirect: 'error',
        signal: AbortSignal.any([this.#closed.signal, stop.signal]),
      });
      if (!res.ok || !res.body) throw new Error(`知らせを受け取れません（${res.status}）`);
      const decoder = new TextDecoder();
      const reader = res.body.getReader();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        alive();
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (line) this.#receive(JSON.parse(line) as Envelope, onHello);
        }
      }
    } finally {
      clearTimeout(silent);
    }
  }

  #receive({ seq, data }: Envelope, onHello: () => void): void {
    switch (data.kind) {
      case 'hello':
        onHello();
        this.#instance = data.instance;
        if (!data.resumed) {
          this.#seq = data.seq;
          this.#opts.onReset();
        }
        this.#opts.onState({ state: 'connected', name: data.name });
        return;
      case 'thread':
        this.#opts.onEvent(data.event);
        break;
      case 'project':
        this.#opts.onProjectEvent(data.event);
        break;
      default:
    }
    if (seq > 0) this.#seq = seq;
  }
}
