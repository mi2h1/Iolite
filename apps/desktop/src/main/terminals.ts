/**
 * アプリの中で使うターミナル（端末ごとの標準シェル）。node-pty で擬似端末を作る。
 * 中身はこの端末のメモリにだけ置き、セーブデータには入れない（秘密情報が混ざりやすいため）。
 */
import { accessSync, chmodSync, constants, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { type IPty, spawn } from 'node-pty';

export interface TerminalInfo {
  id: string;
  /** 表示名（シェルの名前） */
  title: string;
  cwd: string;
}

export interface TerminalCallbacks {
  onData(id: string, data: string): void;
  onExit(id: string, exitCode: number): void;
}

/** 端末ごとの標準シェル。Windows は PowerShell 7 があればそれ、なければ Windows PowerShell */
/**
 * Mac・Linux：node-pty の spawn-helper に実行の権限がなければ付ける。
 * npm に置かれた node-pty 1.1.0 は権限が 644 のままで、「posix_spawnp failed」になるため（配布版は afterPack でも付けている）
 */
function ensureSpawnHelper(): void {
  if (process.platform === 'win32') return;
  try {
    const lib = path.dirname(createRequire(__filename).resolve('node-pty'));
    const root = path.dirname(lib).replace('app.asar', 'app.asar.unpacked');
    const helper = path.join(root, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper');
    if (!existsSync(helper)) return;
    try {
      accessSync(helper, constants.X_OK);
    } catch {
      chmodSync(helper, 0o755);
    }
  } catch {
    // 付けられなくても、開くときのエラーで知らせる
  }
}

export function defaultShell(): { file: string; args: string[]; title: string } {
  if (process.platform === 'win32') {
    const dirs = (process.env['PATH'] ?? '').split(path.delimiter);
    const pwsh = dirs.map((d) => path.join(d, 'pwsh.exe')).find((p) => existsSync(p));
    if (pwsh) return { file: pwsh, args: ['-NoLogo'], title: 'PowerShell' };
    return { file: 'powershell.exe', args: ['-NoLogo'], title: 'Windows PowerShell' };
  }
  if (process.platform === 'darwin') {
    return { file: process.env['SHELL'] || '/bin/zsh', args: ['-l'], title: 'zsh' };
  }
  return { file: process.env['SHELL'] || '/bin/bash', args: ['-l'], title: 'bash' };
}

/** 実行ファイルをシェルで呼ぶ形にする（PowerShell は & '…'、zsh・bash は '…'） */
export function shellInvoke(file: string, args: string[]): string {
  if (process.platform === 'win32') {
    const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
    return `& ${q(file)} ${args.join(' ')}`;
  }
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  return `${q(file)} ${args.join(' ')}`;
}

export class Terminals {
  readonly #ptys = new Map<string, IPty>();
  readonly #callbacks: TerminalCallbacks;
  #seq = 0;

  constructor(callbacks: TerminalCallbacks) {
    this.#callbacks = callbacks;
  }

  /**
   * ターミナルを開く。
   * @param command 開いたらすぐ実行するコマンド（ログインの手順など）。シェルの文法で書いたもの
   * @param title 表示名（省略時はシェルの名前）
   */
  create(cwd: string, cols = 80, rows = 24, command?: string, title?: string): TerminalInfo {
    ensureSpawnHelper();
    const shell = defaultShell();
    const id = `term-${++this.#seq}`;
    const pty = spawn(shell.file, shell.args, {
      name: 'xterm-256color',
      cols,
      rows,
      cwd,
      env: { ...process.env, TERM_PROGRAM: 'Iolite' } as Record<string, string>,
    });
    pty.onData((data) => this.#callbacks.onData(id, data));
    pty.onExit(({ exitCode }) => {
      this.#ptys.delete(id);
      this.#callbacks.onExit(id, exitCode);
    });
    this.#ptys.set(id, pty);
    // 入力はシェルが受け付けられるようになるまで溜められるので、すぐ書いてよい
    if (command) pty.write(`${command}\r`);
    return { id, title: title ?? shell.title, cwd };
  }

  write(id: string, data: string): void {
    this.#ptys.get(id)?.write(data);
  }

  resize(id: string, cols: number, rows: number): void {
    if (cols > 0 && rows > 0) this.#ptys.get(id)?.resize(Math.floor(cols), Math.floor(rows));
  }

  kill(id: string): void {
    this.#ptys.get(id)?.kill();
    this.#ptys.delete(id);
  }

  killAll(): void {
    for (const id of [...this.#ptys.keys()]) this.kill(id);
  }
}
