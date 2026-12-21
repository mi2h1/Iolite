/**
 * 起動する Antigravity CLI（agy）の実行ファイルを探す。
 * 公式のインストーラーは PATH に入れないことがあるので、決まった置き場所も見る
 * （Windows：%LOCALAPPDATA%\agy\bin\agy.exe、Mac・Linux：~/.local/bin/agy）。
 */
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface ResolveAgyBinaryOptions {
  platform?: NodeJS.Platform;
  pathEnv?: string;
  /** 明示的な指定（環境変数 IOLITE_AGY_PATH） */
  override?: string;
  localAppData?: string;
  home?: string;
  exists?: (p: string) => boolean;
}

export function resolveAgyBinary(options: ResolveAgyBinaryOptions = {}): string | undefined {
  const platform = options.platform ?? process.platform;
  const exists = options.exists ?? existsSync;
  const override = options.override ?? process.env['IOLITE_AGY_PATH'];
  if (override) return exists(override) ? override : undefined;
  const p = platform === 'win32' ? path.win32 : path.posix;
  const name = platform === 'win32' ? 'agy.exe' : 'agy';
  const dirs = (options.pathEnv ?? process.env['PATH'] ?? '').split(p.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const bin = p.join(dir, name);
    if (exists(bin)) return bin;
  }
  const home = options.home ?? os.homedir();
  const candidates =
    platform === 'win32'
      ? [p.join(options.localAppData ?? process.env['LOCALAPPDATA'] ?? p.join(home, 'AppData', 'Local'), 'agy', 'bin', name)]
      : [p.join(home, '.local', 'bin', name)];
  return candidates.find((c) => exists(c));
}
