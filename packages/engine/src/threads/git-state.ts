import { runGit } from '../store/git.ts';

/** 再開パケットに入れる git の状態 */
export interface GitSnapshot {
  branch: string;
  /** 未コミットの変更（`git status --porcelain` の行） */
  changes: string[];
  /** 直近のコミット（1行ずつ） */
  recentCommits: string[];
}

/** 作業フォルダの git の状態を取る。git リポジトリでなければ undefined */
export async function takeGitSnapshot(cwd: string, commits = 5): Promise<GitSnapshot | undefined> {
  const inside = await runGit(cwd, ['rev-parse', '--is-inside-work-tree']);
  if (inside.exitCode !== 0) return undefined;
  const branch = await runGit(cwd, ['symbolic-ref', '--short', '-q', 'HEAD']);
  const status = await runGit(cwd, ['status', '--porcelain']);
  // コミットがまだないリポジトリでは失敗するので、そのときは空にする
  const log = await runGit(cwd, ['log', `-${commits}`, '--oneline', '--no-decorate']);
  const lines = (s: string) => s.split(/\r?\n/).filter((l) => l.trim());
  return {
    branch: branch.exitCode === 0 ? branch.stdout.trim() : '（ブランチなし）',
    changes: lines(status.stdout),
    recentCommits: log.exitCode === 0 ? lines(log.stdout) : [],
  };
}
