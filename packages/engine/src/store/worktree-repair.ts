/**
 * 動かしたフォルダの worktree を直す。
 * フォルダの名前を変えると、git の worktree の記録（.git/worktrees と、worktree の .git ファイル）が古い場所を指したままになる。
 * `git worktree prune` で片付けると、名前を変えたほかの worktree の記録まで消してしまうので使わない。
 * 代わりに `git worktree repair` で場所を付け直し、記録がもう無いときは中身を残して作り直す。
 */
import { existsSync } from 'node:fs';
import { cp, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { runGit } from './git.ts';

/** worktree のフォルダはあるのに使えないとき、場所を付け直す */
export async function repairWorktree(repo: string, dir: string): Promise<void> {
  if (existsSync(path.join(dir, '.git'))) await runGit(repo, ['worktree', 'repair', dir]);
}

/**
 * 記録が失われた worktree を作り直す。フォルダをよけて add し、よけた中身（コミットしていない変更も）を戻す
 */
export async function recreateWorktree(dir: string, add: () => Promise<unknown>): Promise<void> {
  if (!existsSync(dir)) {
    await add();
    return;
  }
  const aside = `${dir}.moved-${Date.now()}`;
  await rename(dir, aside);
  try {
    await add();
  } catch (err) {
    // 作れなければ元に戻す
    await rename(aside, dir).catch(() => undefined);
    throw err;
  }
  await cp(aside, dir, {
    recursive: true,
    force: true,
    filter: (src) => path.relative(aside, src) !== '.git',
  });
  await rm(aside, { recursive: true, force: true });
}
