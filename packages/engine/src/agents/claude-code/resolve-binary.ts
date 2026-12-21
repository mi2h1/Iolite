import { existsSync } from 'node:fs';
import path from 'node:path';

export interface ResolveClaudeBinaryOptions {
  platform?: NodeJS.Platform;
  /** PATH 環境変数の値 */
  pathEnv?: string;
  /** 明示的な指定（設定や環境変数 IOLITE_CLAUDE_PATH） */
  override?: string;
  exists?: (p: string) => boolean;
}

/**
 * 起動する Claude Code CLI の実行ファイルを探す。
 * シェルを挟まずに起動したいので、Windows では .cmd ではなく本体の claude.exe を探す。
 * - ネイティブ版：PATH 上の claude.exe
 * - npm 版：PATH 上の claude.cmd の隣にある node_modules/@anthropic-ai/claude-code/bin/claude.exe
 */
export function resolveClaudeBinary(options: ResolveClaudeBinaryOptions = {}): string | undefined {
  const platform = options.platform ?? process.platform;
  const exists = options.exists ?? existsSync;
  const override = options.override ?? process.env['IOLITE_CLAUDE_PATH'];
  if (override) return exists(override) ? override : undefined;

  const p = platform === 'win32' ? path.win32 : path.posix;
  const dirs = (options.pathEnv ?? process.env['PATH'] ?? '').split(p.delimiter).filter(Boolean);

  for (const dir of dirs) {
    if (platform === 'win32') {
      const exe = p.join(dir, 'claude.exe');
      if (exists(exe)) return exe;
      if (exists(p.join(dir, 'claude.cmd'))) {
        const npmExe = p.join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
        if (exists(npmExe)) return npmExe;
      }
    } else {
      const bin = p.join(dir, 'claude');
      if (exists(bin)) return bin;
    }
  }
  return undefined;
}
