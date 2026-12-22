/**
 * Claude Code CLI の版の確認と更新。
 * モデルの一覧と「Opus」などの呼び名の指す先は CLI が持っているので、CLI が古いと新しいモデルに追従できない。
 * 新しい版があるかは npm の公開情報で確かめ（端末やアカウントの情報は送らない）、更新は CLI 自身の `claude update` に任せる。
 * agy は起動のたびに自分で確かめて更新するので、ここでは扱わない。
 */
import { spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { devNull } from 'node:os';
import { resolveClaudeBinary } from './resolve-binary.ts';

const LATEST_URL = 'https://registry.npmjs.org/@anthropic-ai/claude-code/latest';

export interface CliVersionInfo {
  /** 入っている版（CLI がなければ undefined） */
  current?: string;
  /** 公開されている最新の版（確かめられなければ undefined） */
  latest?: string;
  /** 入っている版より新しい版がある */
  available: boolean;
}

/** `claude --version` の出力（2.1.353 (Claude Code)）などから版を取り出す */
export function parseCliVersion(text: string): string | undefined {
  return /\b(\d+\.\d+\.\d+)\b/.exec(text)?.[1];
}

/** a が b より新しいか（x.y.z を数として比べる） */
export function isNewerVersion(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) {
    const d = (x![i] ?? 0) - (y![i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return false;
}

export function compareCli(current: string | undefined, latest: string | undefined): CliVersionInfo {
  return {
    ...(current ? { current } : {}),
    ...(latest ? { latest } : {}),
    available: !!current && !!latest && isNewerVersion(latest, current),
  };
}

/** CLI を1回だけ動かす（コマンドの窓が出ないよう、隠したコンソール付きで起動する） */
function run(args: string[], timeoutMs: number): Promise<{ code: number | null; output: string } | undefined> {
  const binary = resolveClaudeBinary();
  if (!binary) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const hidden = process.platform === 'win32' ? openSync(devNull, 'r') : undefined;
    const child = spawn(binary, args, {
      stdio: ['ignore', 'pipe', 'pipe', ...(hidden === undefined ? [] : [hidden])],
      windowsHide: true,
    });
    if (hidden !== undefined) closeSync(hidden);
    let output = '';
    const add = (t: Buffer) => (output += t.toString('utf8'));
    child.stdout?.on('data', add);
    child.stderr?.on('data', add);
    const timer = setTimeout(() => child.kill(), timeoutMs);
    const finish = (code: number | null) => {
      clearTimeout(timer);
      resolve({ code, output });
    };
    child.on('error', () => finish(null));
    child.on('close', finish);
  });
}

async function installedVersion(): Promise<string | undefined> {
  return parseCliVersion((await run(['--version'], 20_000))?.output ?? '');
}

async function latestVersion(): Promise<string | undefined> {
  try {
    const res = await fetch(LATEST_URL, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return undefined;
    const body: unknown = await res.json();
    const version = typeof body === 'object' && body !== null ? (body as { version?: unknown }).version : undefined;
    return typeof version === 'string' ? parseCliVersion(version) : undefined;
  } catch {
    // つながらないときは「更新なし」と同じに扱う（次の確認で分かる）
    return undefined;
  }
}

export async function checkClaudeCli(): Promise<CliVersionInfo> {
  const [current, latest] = await Promise.all([installedVersion(), latestVersion()]);
  return compareCli(current, latest);
}

/** CLI を更新して、更新後の版を確かめる。新しくならなければエラーにする */
export async function updateClaudeCli(): Promise<CliVersionInfo> {
  const before = await installedVersion();
  const result = await run(['update'], 10 * 60_000);
  if (!result) throw new Error('Claude Code の CLI が見つかりません');
  const after = await checkClaudeCli();
  if (!after.current || (before && !isNewerVersion(after.current, before) && after.available)) {
    const detail = result.output.trim().split(/\r?\n/).slice(-3).join(' ').slice(0, 300);
    throw new Error(`Claude Code を更新できませんでした。ターミナルで claude update を試してください${detail ? `（${detail}）` : ''}`);
  }
  return after;
}
