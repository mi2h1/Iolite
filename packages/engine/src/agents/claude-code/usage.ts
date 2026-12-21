/**
 * Claude Code の利用上限（5時間・7日の枠）を、メッセージを送らずに取る。
 * CLI を stream-json で起動し、問い合わせ get_usage の答えから使用率とリセットの時刻だけを取り出す
 * （金額やアカウントの情報は使わない）。
 */
import { spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import type { RateLimitWindow } from '../types.ts';
import { resolveClaudeBinary } from './resolve-binary.ts';

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** get_usage の答えから、枠ごとの使用率（0〜1）とリセットの時刻（UNIX 秒）を取り出す */
export function parseUsageWindows(response: unknown): RateLimitWindow[] {
  if (!isObj(response) || !isObj(response['rate_limits'])) return [];
  const limits = response['rate_limits'];
  const out: RateLimitWindow[] = [];
  for (const name of ['five_hour', 'seven_day']) {
    const w = limits[name];
    if (!isObj(w)) continue;
    const pct = typeof w['utilization_precise'] === 'number' ? w['utilization_precise'] : w['utilization'];
    if (typeof pct !== 'number' || !Number.isFinite(pct)) continue;
    const resets = typeof w['resets_at'] === 'string' ? Date.parse(w['resets_at']) : NaN;
    out.push({ name, utilization: pct / 100, ...(Number.isFinite(resets) ? { resetsAt: Math.round(resets / 1000) } : {}) });
  }
  return out;
}

/** モデルの一覧の1つ（CLI の初期化の返事の models から） */
export interface ClaudeModelInfo {
  /** 選ぶときの値（opus・sonnet など） */
  value: string;
  /** 表示名（Opus 5.5 など。新しいモデルが出て CLI が更新されれば変わる） */
  displayName: string;
  /** 実際のモデルの名前（claude-opus-5-5 など） */
  resolvedModel?: string;
}

/** 初期化の返事から、モデルの一覧を取り出す（「既定」は除く） */
export function parseModels(response: unknown): ClaudeModelInfo[] {
  if (!isObj(response) || !Array.isArray(response['models'])) return [];
  return response['models'].flatMap((m): ClaudeModelInfo[] => {
    if (!isObj(m) || typeof m['value'] !== 'string' || typeof m['displayName'] !== 'string') return [];
    if (m['value'] === 'default') return [];
    return [
      {
        value: m['value'],
        displayName: m['displayName'],
        ...(typeof m['resolvedModel'] === 'string' ? { resolvedModel: m['resolvedModel'] } : {}),
      },
    ];
  });
}

/**
 * CLI を stream-json で短く起動し、初期化してから問い合わせを1つ送って、その答えを返す（取れなければ undefined）。
 * request を省くと、初期化の返事そのものを返す
 */
function queryClaude(
  options: { binaryPath?: string; timeoutMs?: number },
  request?: Json,
): Promise<Json | undefined> {
  const binary = options.binaryPath ?? resolveClaudeBinary();
  if (!binary) return Promise.resolve(undefined);
  const wanted = request ? 'iolite-query' : 'iolite-init';
  return new Promise((resolve) => {
    // コマンドの窓が出ないよう、セッションと同じく隠したコンソール付きで起動する
    const hidden = process.platform === 'win32' ? openSync(devNull, 'r') : undefined;
    let child;
    try {
      child = spawn(binary, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'], {
        cwd: tmpdir(),
        stdio: hidden === undefined ? ['pipe', 'pipe', 'ignore'] : ['pipe', 'pipe', 'ignore', hidden],
        windowsHide: true,
      });
    } catch {
      resolve(undefined);
      return;
    } finally {
      if (hidden !== undefined) closeSync(hidden);
    }
    let settled = false;
    const finish = (value: Json | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdin?.end();
      setTimeout(() => child.kill(), 2000).unref();
      resolve(value);
    };
    const timer = setTimeout(() => finish(undefined), options.timeoutMs ?? 20_000);
    child.on('error', () => finish(undefined));
    child.on('exit', () => finish(undefined));
    let buffer = '';
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      buffer += chunk;
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        let msg: unknown;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (!isObj(msg) || msg['type'] !== 'control_response' || !isObj(msg['response'])) continue;
        const res = msg['response'];
        if (res['request_id'] !== wanted) continue;
        finish(res['subtype'] === 'success' && isObj(res['response']) ? res['response'] : undefined);
      }
    });
    const send = (id: string, body: Json) =>
      child.stdin?.write(`${JSON.stringify({ type: 'control_request', request_id: id, request: body })}\n`);
    send('iolite-init', { subtype: 'initialize' });
    if (request) send('iolite-query', request);
  });
}

/** 利用上限を取る（取れなければ空。待つのは長くても timeoutMs） */
export async function fetchClaudeUsage(options: { binaryPath?: string; timeoutMs?: number } = {}): Promise<RateLimitWindow[]> {
  return parseUsageWindows(await queryClaude(options, { subtype: 'get_usage' }));
}

/** モデルの一覧（表示名つき）を取る（取れなければ空） */
export async function fetchClaudeModels(options: { binaryPath?: string; timeoutMs?: number } = {}): Promise<ClaudeModelInfo[]> {
  return parseModels(await queryClaude(options));
}
