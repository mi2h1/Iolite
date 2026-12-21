/**
 * 作業フォルダの変更（差分パネル用）。git の状態から機械的に取る。
 * 「取り込み」は git add（ステージ）、「戻す」は最後のコミットの状態に戻す（新しいファイルは消す）。
 */
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { git, runGit } from '../store/git.ts';

export type ChangeStatus = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'conflicted';

export interface FileChange {
  /** 作業フォルダからの相対パス（区切りは /） */
  path: string;
  /** 名前を変えたときの元の名前 */
  from?: string;
  status: ChangeStatus;
  /** 取り込み済み（ステージ済み）で、作業フォルダ側に追加の変更がない */
  staged: boolean;
}

function statusOf(x: string, y: string): ChangeStatus {
  if (x === '?' && y === '?') return 'untracked';
  if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')) return 'conflicted';
  if (x === 'R' || y === 'R') return 'renamed';
  if (x === 'A' || y === 'A') return 'added';
  if (x === 'D' || y === 'D') return 'deleted';
  return 'modified';
}

/** `git status --porcelain=v1 -z` を読む */
export function parseStatus(output: string): FileChange[] {
  const parts = output.split('\0');
  const changes: FileChange[] = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (!entry || entry.length < 4) continue;
    const x = entry[0] ?? ' ';
    const y = entry[1] ?? ' ';
    const file = entry.slice(3);
    const status = statusOf(x, y);
    const change: FileChange = { path: file, status, staged: x !== ' ' && x !== '?' && y === ' ' };
    // 名前の変更は、次の要素に元の名前が入っている
    if (x === 'R' || x === 'C') {
      change.from = parts[i + 1];
      i += 1;
    }
    changes.push(change);
  }
  return changes;
}

export async function listChanges(cwd: string): Promise<FileChange[]> {
  const out = await git(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  return parseStatus(out);
}

/** 作業フォルダの外を指していないかを確かめる */
function safePath(cwd: string, file: string): string {
  const full = path.resolve(cwd, file);
  const rel = path.relative(cwd, full);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`作業フォルダの外のファイルです: ${file}`);
  return full;
}

async function hasHead(cwd: string): Promise<boolean> {
  return (await runGit(cwd, ['rev-parse', '--verify', '-q', 'HEAD'])).exitCode === 0;
}

/** ファイル1つの差分（unified diff）。最後のコミットとの比較 */
export async function fileDiff(cwd: string, file: string): Promise<string> {
  safePath(cwd, file);
  const change = (await listChanges(cwd)).find((c) => c.path === file);
  if (!change) return '';
  if (change.status === 'untracked') {
    // 新しいファイルは、空のファイルとの比較で出す（差分があると終了コード 1）
    const r = await runGit(cwd, ['diff', '--no-index', '--no-color', '--', '/dev/null', file]);
    return r.stdout;
  }
  const base = (await hasHead(cwd)) ? ['HEAD'] : ['--cached'];
  const paths = change.from ? [change.from, file] : [file];
  const r = await runGit(cwd, ['diff', '--no-color', '-M', ...base, '--', ...paths]);
  return r.stdout;
}

/** 取り込み：変更をステージする */
export async function acceptChange(cwd: string, file: string): Promise<void> {
  safePath(cwd, file);
  await git(cwd, ['add', '-A', '--', file]);
}

/** 戻す：最後のコミットの状態に戻す。コミットにないファイルは消す */
export async function revertChange(cwd: string, file: string): Promise<void> {
  const full = safePath(cwd, file);
  const change = (await listChanges(cwd)).find((c) => c.path === file);
  if (!change) return;
  if (change.status === 'untracked') {
    await rm(full, { force: true });
    return;
  }
  if (change.status === 'added' || !(await hasHead(cwd))) {
    // コミットに一度も入っていないファイル：ステージから外して消す
    await git(cwd, ['rm', '-q', '--cached', '-f', '--', file]);
    await rm(full, { force: true });
    return;
  }
  const paths = change.from ? [change.from, file] : [file];
  await git(cwd, ['restore', '--source=HEAD', '--staged', '--worktree', '--', ...paths]);
  if (change.from) await rm(full, { force: true });
}
