import { spawn } from 'node:child_process';

export class GitError extends Error {
  readonly args: readonly string[];
  readonly stderr: string;
  readonly exitCode: number | null;

  constructor(args: readonly string[], stderr: string, exitCode: number | null) {
    super(`git ${args.join(' ')} が失敗しました（終了コード ${exitCode}）: ${stderr.trim()}`);
    this.name = 'GitError';
    this.args = args;
    this.stderr = stderr;
    this.exitCode = exitCode;
  }
}

export interface GitResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

/**
 * git をシェルを挟まずに実行する。終了コードが 0 以外でも例外にしない（判定は呼び出し側）。
 * - 認証の入力待ちで止まらないように、端末での入力を禁止する
 * - エラー文で判定できるように、メッセージは英語に固定する
 */
export function runGit(cwd: string, args: readonly string[], input?: string): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, {
      cwd,
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', LANG: 'C' },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
    child.on('error', reject);
    child.on('close', (exitCode) => resolve({ stdout, stderr, exitCode }));
    // git が入力を読む前に終わると、書き込み側に EPIPE が起きる。結果は終了コードで判断するので、ここでは受け止めるだけ
    child.stdin.on('error', () => undefined);
    if (input) child.stdin.end(input);
    else child.stdin.end();
  });
}

/** git を実行し、失敗したら GitError を投げる。標準出力の末尾の改行は落とす */
export async function git(cwd: string, args: readonly string[], input?: string): Promise<string> {
  const r = await runGit(cwd, args, input);
  if (r.exitCode !== 0) throw new GitError(args, r.stderr, r.exitCode);
  return r.stdout.replace(/\r?\n$/, '');
}
