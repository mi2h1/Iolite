/**
 * Antigravity CLI（agy）の状態：ログインの有無・モデルの一覧・利用上限。
 * どれもメッセージを送らずに、agy のコマンド（`agy models`・`agy usage`）で取る。
 */
import { execFile } from 'node:child_process';
import type { RateLimitWindow } from '../types.ts';
import { resolveAgyBinary } from './resolve-binary.ts';

export interface AgyModelInfo {
  /** 選ぶときの値（gemini-4-neon など。思考の量は別に選ぶ） */
  value: string;
  /** 表示名（Gemini Neon など） */
  displayName: string;
}

/** 利用上限の枠のまとまり（Gemini と「Claude・GPT」で別々に数える） */
export interface AgyUsageGroup {
  name: string;
  windows: RateLimitWindow[];
}

const LEVEL = /-(?:low|medium|high|xhigh)$/;

/** `agy models` の出力（ID と表示名がタブ区切り。思考の量ごとに並ぶ）を、モデルごとにまとめる */
export function parseAgyModels(stdout: string): AgyModelInfo[] {
  const out: AgyModelInfo[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const [id, name] = line.split('\t');
    if (!id || !name || !/^[\w.-]+$/.test(id.trim())) continue;
    const value = id.trim().replace(LEVEL, '');
    const displayName = name.trim().replace(/\s*\((?:Low|Medium|High|XHigh)\)$/, '');
    if (!out.some((m) => m.value === value)) out.push({ value, displayName });
  }
  return out;
}

/** `agy usage` の出力（まとまり・枠・残り・リセットの時刻がタブ区切り）を、使用率に直してまとめる */
export function parseAgyUsage(stdout: string): AgyUsageGroup[] {
  const groups: AgyUsageGroup[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const cols = line.split('\t').map((c) => c.trim());
    if (cols.length < 3) continue;
    const [group, label, remaining, resets] = cols;
    const pct = Number(remaining?.replace('%', ''));
    if (!group || !label || !Number.isFinite(pct)) continue;
    const name = /five hour/i.test(label) ? 'five_hour' : /week/i.test(label) ? 'seven_day' : undefined;
    if (!name) continue;
    const at = resets ? Date.parse(resets) : NaN;
    let g = groups.find((x) => x.name === group);
    if (!g) {
      g = { name: group, windows: [] };
      groups.push(g);
    }
    g.windows.push({ name, utilization: Math.min(Math.max(1 - pct / 100, 0), 1), ...(Number.isFinite(at) ? { resetsAt: Math.round(at / 1000) } : {}) });
  }
  return groups;
}

function run(args: string[], binaryPath = resolveAgyBinary()): Promise<{ ok: boolean; stdout: string } | undefined> {
  if (!binaryPath) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    execFile(binaryPath, args, { timeout: 30_000, windowsHide: true }, (err, stdout) => resolve({ ok: !err, stdout: String(stdout) }));
  });
}

/** agy が入っているか・ログインしているか（モデルの一覧が取れればログイン済み） */
export async function agyAuthStatus(binaryPath?: string): Promise<{ installed: boolean; loggedIn: boolean }> {
  const r = await run(['models'], binaryPath);
  if (!r) return { installed: false, loggedIn: false };
  return { installed: true, loggedIn: r.ok && parseAgyModels(r.stdout).length > 0 };
}

export async function fetchAgyModels(binaryPath?: string): Promise<AgyModelInfo[]> {
  const r = await run(['models'], binaryPath);
  return r?.ok ? parseAgyModels(r.stdout) : [];
}

export async function fetchAgyUsage(binaryPath?: string): Promise<AgyUsageGroup[]> {
  const r = await run(['usage'], binaryPath);
  return r?.ok ? parseAgyUsage(r.stdout) : [];
}
