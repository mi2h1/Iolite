/**
 * つながっている端末へ知らせを配る。
 * - 知らせに通し番号を付けてしばらく取っておき、回線が切れた端末には続きから送る
 * - 返答の途中のイベントをスレッドごとに取っておき、途中から開いた端末にも同じ進み具合を見せる
 */
import type { BackgroundTask, HostEvent, HostThreadEvent, LogEntry, Plan } from '@iolite/engine';
import type { Envelope, ServerEvent } from './protocol.ts';

export interface Subscriber {
  client: string;
  /** 1行分（改行を含む） */
  write(line: string): void;
}

interface LiveTurn {
  projectId: string;
  startedAt: number;
  events: HostThreadEvent[];
}

/** 途中から見る端末には要らないもの（全体に関わる知らせで、会話には出ない） */
const NOT_REPLAYED = new Set<HostThreadEvent['type']>(['busy', 'thread_updated', 'rate_limit', 'stderr', 'resync', 'summary_updated', 'subagent']);

/** 取っておく量の上限 */
const MAX_ITEMS = 5000;
const MAX_CHARS = 16 * 1024 * 1024;

export class EventHub {
  readonly instance: string;
  readonly #subscribers = new Set<Subscriber>();
  #recent: { seq: number; to?: string; origin?: string; line: string }[] = [];
  #chars = 0;
  #seq = 0;
  readonly #live = new Map<string, LiveTurn>();
  /** 「返答中」になる直前に届いた発言（返答中になったら、途中経過の先頭に入れる） */
  readonly #opening = new Map<string, HostThreadEvent>();

  /** 裏で動いている作業（返答が終わったあとも残るので、途中経過とは別に持つ） */
  readonly #background = new Map<string, BackgroundTask[]>();

  constructor(instance: string) {
    this.instance = instance;
  }

  get seq(): number {
    return this.#seq;
  }

  /** 知らせを配る。to なら1台だけに、origin ならその端末以外に送る */
  publish(data: ServerEvent, options: { to?: string; origin?: string } = {}): void {
    const seq = ++this.#seq;
    const line = `${JSON.stringify({ seq, data } satisfies Envelope)}\n`;
    const item = { seq, line, ...options };
    this.#recent.push(item);
    this.#chars += line.length;
    while (this.#recent.length > MAX_ITEMS || (this.#chars > MAX_CHARS && this.#recent.length > 1)) {
      this.#chars -= this.#recent.shift()!.line.length;
    }
    for (const s of this.#subscribers) if (isFor(item, s.client)) s.write(line);
  }

  /** エンジンのイベントを受ける（途中経過に加えてから配る） */
  thread(event: HostEvent, options: { origin?: string } = {}): void {
    this.#track(event);
    this.publish({ kind: 'thread', event, ...(options.origin ? { origin: options.origin } : {}) }, options);
  }

  #track({ projectId, threadId, event }: HostEvent): void {
    if (event.type === 'background_tasks') {
      if (event.tasks.length > 0) this.#background.set(threadId, event.tasks);
      else this.#background.delete(threadId);
      return;
    }
    if (event.type === 'busy') {
      if (!event.busy) {
        this.#live.delete(threadId);
      } else if (!this.#live.has(threadId)) {
        const opening = this.#opening.get(threadId);
        this.#live.set(threadId, { projectId, startedAt: Date.now(), events: opening ? [opening] : [] });
      }
      this.#opening.delete(threadId);
      return;
    }
    const live = this.#live.get(threadId);
    if (!live && (event.type === 'user_message' || event.type === 'external_message')) this.#opening.set(threadId, event);
    if (!live || NOT_REPLAYED.has(event.type)) return;
    // 少しずつ届く文字はつなげて持つ
    const last = live.events.at(-1);
    if ((event.type === 'text_delta' || event.type === 'thinking_delta') && last?.type === event.type) {
      live.events[live.events.length - 1] = { ...event, text: last.text + event.text };
    } else {
      live.events.push(event);
    }
  }

  isBusy(threadId: string): boolean {
    return this.#live.has(threadId);
  }

  /** その許可に、もう答えたか */
  isAnswered(threadId: string, requestId: string): boolean {
    return this.#live.get(threadId)?.events.some((e) => (e.type === 'permission_answered' || e.type === 'permission_cancelled') && e.requestId === requestId) ?? false;
  }

  /** 会話のいまの全体を、その端末だけに送る（知らせと同じ列に並べるので、前後のイベントと食い違わない） */
  resync(to: string, projectId: string, threadId: string, entries: readonly LogEntry[], plan?: Plan): void {
    const live = this.#live.get(threadId);
    const background = this.#background.get(threadId);
    const event: HostThreadEvent = {
      type: 'resync',
      // 返答の途中の分は live から組み立てるので、記録のほうからは除く
      entries: live ? entries.filter((e) => Date.parse(e.ts) < live.startedAt) : [...entries],
      ...(plan ? { plan } : {}),
      ...(live ? { live: { startedAt: live.startedAt, events: live.events } } : {}),
      ...(background ? { background } : {}),
    };
    this.publish({ kind: 'thread', event: { projectId, threadId, event } }, { to });
  }

  /** 知らせを受け取り始める。after から続けられなければ、いまの様子（返答中のスレッド）を送る */
  subscribe(subscriber: Subscriber, options: { hello: { version: number; name: string }; after?: number; instance?: string }): () => void {
    const { after } = options;
    const first = this.#recent[0]?.seq ?? this.#seq + 1;
    const resumed = after !== undefined && options.instance === this.instance && after <= this.#seq && after >= first - 1;
    const direct = (data: ServerEvent, seq = 0) => subscriber.write(`${JSON.stringify({ seq, data } satisfies Envelope)}\n`);
    direct({ kind: 'hello', ...options.hello, instance: this.instance, seq: this.#seq, resumed });
    if (resumed) {
      for (const item of this.#recent) if (item.seq > after && isFor(item, subscriber.client)) subscriber.write(item.line);
    } else {
      for (const [threadId, live] of this.#live) {
        direct({ kind: 'thread', event: { projectId: live.projectId, threadId, event: { type: 'busy', busy: true } } });
      }
    }
    this.#subscribers.add(subscriber);
    return () => this.#subscribers.delete(subscriber);
  }
}

const isFor = (item: { to?: string; origin?: string }, client: string) =>
  item.origin !== client && (item.to === undefined || item.to === client);
