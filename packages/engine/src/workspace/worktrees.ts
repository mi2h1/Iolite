/**
 * スレッドの作業場所（git worktree）。
 * - ブランチ：iolite/<スレッドID>
 * - 場所：リポジトリの隣の「<リポジトリ名>.worktrees/<スレッドID>」（本体のフォルダを汚さない）
 * 場所は端末ごとに決まるので、セーブデータにはブランチ名だけを書く。ほかの端末ではブランチから取り出す。
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { git, runGit } from '../store/git.ts';
import { recreateWorktree, repairWorktree } from '../store/worktree-repair.ts';

export const branchForThread = (threadId: string) => `iolite/${threadId}`;

export function worktreePathFor(repoRoot: string, threadId: string): string {
  return path.join(path.dirname(repoRoot), `${path.basename(repoRoot)}.worktrees`, threadId);
}

async function hasRemote(repo: string): Promise<boolean> {
  return (await git(repo, ['remote'])).split(/\r?\n/).includes('origin');
}

/** 作業場所を用意する（なければ作る）。場所を返す */
export async function ensureWorktree(repoRoot: string, threadId: string): Promise<string> {
  const branch = branchForThread(threadId);
  const dir = worktreePathFor(repoRoot, threadId);

  const headOf = async () => {
    const head = await runGit(dir, ['symbolic-ref', '--short', 'HEAD']);
    return head.exitCode === 0 ? head.stdout.trim() : undefined;
  };
  if (existsSync(path.join(dir, '.git'))) {
    // フォルダの名前を変えたなどで、記録が古い場所を指していれば付け直す
    if ((await headOf()) === undefined) await repairWorktree(repoRoot, dir);
    const head = await headOf();
    if (head === branch) return dir;
    if (head !== undefined) throw new Error(`作業場所のフォルダが別のブランチになっています: ${dir}`);
  }

  // prune は使わない（名前を変えたほかの worktree の記録まで消すため）。記録が失われていれば中身を残して作り直す
  const local = await runGit(repoRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]);
  if (local.exitCode === 0) {
    await recreateWorktree(dir, () => git(repoRoot, ['worktree', 'add', '-f', dir, branch]));
    return dir;
  }

  // ほかの端末で作って push 済みなら、それを取り出す
  if (await hasRemote(repoRoot)) {
    const remote = await runGit(repoRoot, ['ls-remote', '--heads', 'origin', branch]);
    if (remote.exitCode === 0 && remote.stdout.trim()) {
      await git(repoRoot, ['fetch', 'origin', `${branch}:refs/remotes/origin/${branch}`]);
      await git(repoRoot, ['worktree', 'add', '--track', '-b', branch, dir, `origin/${branch}`]);
      return dir;
    }
  }

  // 新しく作る：本体で今開いているコミットから枝分かれさせる
  const head = await runGit(repoRoot, ['rev-parse', '-q', '--verify', 'HEAD']);
  if (head.exitCode !== 0) throw new Error('リポジトリにまだコミットがないため、作業場所を作れません');
  await git(repoRoot, ['worktree', 'add', '-b', branch, dir, 'HEAD']);
  return dir;
}

/** スレッドの作業ブランチ（iolite/t-*）をまとめて push する。リモートがなければ何もしない */
export async function pushThreadBranches(repoRoot: string): Promise<void> {
  if (!(await hasRemote(repoRoot))) return;
  const refs = (await git(repoRoot, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/iolite/t-*']))
    .split(/\r?\n/)
    .filter(Boolean);
  if (refs.length === 0) return;
  await git(repoRoot, ['push', '--porcelain', 'origin', ...refs.map((r) => `${r}:${r}`)]);
}
