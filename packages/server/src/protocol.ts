/**
 * アプリとサーバーの間のやりとりの形。
 * - 求め：POST /rpc（1つの求めに ID を付け、終わるまで同じ ID で聞き直す。回線が切れても二重に実行しない）
 * - 知らせ：GET /events（1行に1つの JSON。通し番号が付き、切れたところから続きを受け取れる）
 */
import type { HostEvent, HostProjectEvent } from '@iolite/engine';

/** 形を変えたら上げる（アプリとサーバーで違っていたら、つながずに知らせる） */
export const PROTOCOL_VERSION = 1;
export const DEFAULT_PORT = 47321;

export type ServerEvent =
  /** つながった。resumed なら、切れていた間の分もこのあと届く。そうでなければ画面を読み直す */
  | { kind: 'hello'; version: number; instance: string; name: string; seq: number; resumed: boolean }
  /** origin：この知らせのもとになった端末（自分なら受け取らない） */
  | { kind: 'thread'; event: HostEvent; origin?: string }
  | { kind: 'project'; event: HostProjectEvent; origin?: string }
  | { kind: 'ping' };

export interface Envelope {
  /** 通し番号（hello と ping は 0） */
  seq: number;
  data: ServerEvent;
}

export interface RpcRequest {
  id: string;
  client: string;
  /** つないだときのサーバーの起動 ID（再起動をまたいで二重に実行しないため） */
  instance?: string;
  method: string;
  args: unknown[];
}

export type RpcResponse =
  | { state: 'done'; result?: unknown }
  | { state: 'failed'; error: string }
  /** まだ終わっていない（同じ ID で聞き直す） */
  | { state: 'pending' }
  /** サーバーが再起動して、求めの行方が分からない */
  | { state: 'lost' };

/** サーバーに送る添付（中身は base64） */
export interface UploadedAttachment {
  kind: 'image' | 'file';
  name: string;
  mediaType?: string;
  data: string;
}
