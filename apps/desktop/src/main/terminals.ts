/**
 * アプリの中で使うターミナル（端末ごとの標準シェル）。node-pty で擬似端末を作る。
 * 中身はこの端末のメモリにだけ置き、セーブデータには入れない（秘密情報が混ざりやすいため）。
 */
import { existsSync } from 'node:fs';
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

export class Terminals {
  readonly #ptys = new Map<string, IPty>();
  readonly #callbacks: TerminalCallbacks;
  #seq = 0;

  constructor(callbacks: TerminalCallbacks) {
    this.#callbacks = callbacks;
  }

  create(cwd: string, cols = 80, rows = 24): TerminalInfo {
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
    return { id, title: shell.title, cwd };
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
