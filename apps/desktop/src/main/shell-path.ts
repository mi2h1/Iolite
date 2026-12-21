/**
 * Mac（と Linux）で、Finder などから起動したアプリには、ターミナルで設定した PATH が引き継がれない。
 * そのままだと /usr/local/bin・/opt/homebrew/bin・~/.local/bin にある claude や gh を見つけられないので、
 * 起動時にログインシェルから PATH を読み、よくある置き場所も足しておく。
 */
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

/** よくある置き場所（ログインシェルから読めなかったときの保険） */
function commonDirs(): string[] {
  const home = os.homedir();
  return [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    path.join(home, '.local', 'bin'),
    path.join(home, '.claude', 'local'),
    path.join(home, '.npm-global', 'bin'),
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
  ];
}

/** ログインシェルの PATH を読む（読めなければ undefined） */
function loginShellPath(): string | undefined {
  const shell = process.env['SHELL'] || '/bin/zsh';
  try {
    const out = execFileSync(shell, ['-ilc', 'printf "__IOLITE_PATH__%s" "$PATH"'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    // シェルの設定ファイルが何か出力しても、印の後ろだけを使う
    const marked = out.split('__IOLITE_PATH__').pop()?.trim();
    return marked || undefined;
  } catch {
    return undefined;
  }
}

/** process.env.PATH を補う。Windows では何もしない */
export function fixShellPath(): void {
  if (process.platform === 'win32') return;
  const parts = [
    ...(loginShellPath()?.split(':') ?? []),
    ...(process.env['PATH']?.split(':') ?? []),
    ...commonDirs(),
  ].filter(Boolean);
  process.env['PATH'] = [...new Set(parts)].join(':');
}
