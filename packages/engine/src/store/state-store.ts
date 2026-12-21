import { existsSync } from 'node:fs';
import { appendFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { git, GitError, runGit } from './git.ts';
import { redactDeep, redactText } from './redact.ts';

/** セーブデータを置くブランチ。コードの履歴とつながらない孤立ブランチにする */
export const STATE_BRANCH = 'iolite/state';
/** ブランチの中でセーブデータを置くフォルダ */
export const STATE_DIR = '.iolite';

export interface StateStoreOptions {
  /** プロジェクトのリポジトリ（中のどのフォルダでも、スレッドの worktree でもよい） */
  repoPath: string;
  /** push・pull する先。既定は origin */
  remote?: string;
  /** そのまま一致させて伏せ字にする値（`.env` から集めたものなど） */
  knownSecrets?: readonly string[];
}

export type PushResult = 'pushed' | 'up-to-date' | 'no-remote';
export type PullResult = 'updated' | 'up-to-date' | 'no-remote';

/**
 * プロジェクトのセーブデータ（`iolite/state` ブランチの `.iolite/`）を読み書きする。
 * ブランチは `<.git>/iolite/state` に worktree として取り出すので、作業フォルダには何も増えない。
 * 書き込みは必ず伏せ字処理を通る。
 */
export class StateStore {
  /** state ブランチを取り出した worktree の場所 */
  readonly worktreePath: string;
  readonly remote: string;
  readonly #knownSecrets: readonly string[];

  private constructor(worktreePath: string, remote: string, knownSecrets: readonly string[]) {
    this.worktreePath = worktreePath;
    this.remote = remote;
    this.#knownSecrets = knownSecrets;
  }

  /** state ブランチを用意して開く。なければリモートから取るか、新しく作る */
  static async open(options: StateStoreOptions): Promise<StateStore> {
    const remote = options.remote ?? 'origin';
    const commonDir = await git(options.repoPath, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
    const worktreePath = path.join(commonDir, 'iolite', 'state');
    const store = new StateStore(worktreePath, remote, options.knownSecrets ?? []);

    if (!(await store.#isStateWorktree())) {
      // 消えた worktree の登録が残っていると追加できないので片付けておく
      await git(options.repoPath, ['worktree', 'prune']);
      await store.#ensureBranch(options.repoPath);
      await git(options.repoPath, ['worktree', 'add', worktreePath, STATE_BRANCH]);
    }
    return store;
  }

  async #isStateWorktree(): Promise<boolean> {
    if (!existsSync(path.join(this.worktreePath, '.git'))) return false;
    const r = await runGit(this.worktreePath, ['symbolic-ref', '--short', 'HEAD']);
    return r.exitCode === 0 && r.stdout.trim() === STATE_BRANCH;
  }

  async #ensureBranch(repoPath: string): Promise<void> {
    const local = await runGit(repoPath, ['show-ref', '--verify', '--quiet', `refs/heads/${STATE_BRANCH}`]);
    if (local.exitCode === 0) return;

    if (await this.#hasRemote(repoPath)) {
      const remoteHeads = await git(repoPath, ['ls-remote', '--heads', this.remote, STATE_BRANCH]);
      if (remoteHeads) {
        await git(repoPath, ['fetch', this.remote, `${STATE_BRANCH}:refs/remotes/${this.remote}/${STATE_BRANCH}`]);
        await git(repoPath, ['branch', '--track', STATE_BRANCH, `${this.remote}/${STATE_BRANCH}`]);
        return;
      }
    }

    // 空のツリーから最初のコミットを作る（古い git でも使える方法）
    const emptyTree = await git(repoPath, ['mktree'], '');
    const commit = await git(repoPath, ['commit-tree', emptyTree, '-m', 'Iolite のセーブデータを開始'], '');
    await git(repoPath, ['branch', STATE_BRANCH, commit]);
  }

  async #hasRemote(cwd = this.worktreePath): Promise<boolean> {
    const remotes = await git(cwd, ['remote']);
    return remotes.split(/\r?\n/).includes(this.remote);
  }

  /** `.iolite/` からの相対パスを、外に出られない絶対パスに変える */
  #resolve(relPath: string): string {
    const base = path.join(this.worktreePath, STATE_DIR);
    const full = path.resolve(base, relPath);
    const rel = path.relative(base, full);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error(`セーブデータの外は読み書きできません: ${relPath}`);
    }
    return full;
  }

  async read(relPath: string): Promise<string | undefined> {
    try {
      return await readFile(this.#resolve(relPath), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw err;
    }
  }

  async readJson<T>(relPath: string): Promise<T | undefined> {
    const text = await this.read(relPath);
    return text === undefined ? undefined : (JSON.parse(text) as T);
  }

  /** ファイル全体を書く。戻り値は伏せ字にした箇所の数 */
  async write(relPath: string, content: string): Promise<number> {
    const full = this.#resolve(relPath);
    const { text, count } = redactText(content, this.#knownSecrets);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, text, 'utf8');
    return count;
  }

  async writeJson(relPath: string, value: unknown): Promise<number> {
    const { value: redacted, count } = redactDeep(value, this.#knownSecrets);
    await this.write(relPath, `${JSON.stringify(redacted, null, 2)}\n`);
    return count;
  }

  /** JSON Lines のファイルに1行足す（会話ログ用） */
  async appendJsonl(relPath: string, value: unknown): Promise<number> {
    const full = this.#resolve(relPath);
    const { value: redacted, count } = redactDeep(value, this.#knownSecrets);
    await mkdir(path.dirname(full), { recursive: true });
    await appendFile(full, `${JSON.stringify(redacted)}\n`, 'utf8');
    return count;
  }

  /** フォルダの中身の名前一覧（なければ空） */
  async list(relDir: string): Promise<string[]> {
    try {
      return (await readdir(this.#resolve(relDir))).sort();
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
  }

  /**
   * `.iolite/` の変更をコミットする。変更がなければ false。
   * セーブデータのコミットには、プロジェクトのコード向けのフック（lint など）を走らせない。
   */
  async commit(message: string): Promise<boolean> {
    await git(this.worktreePath, ['add', '-A', '--', STATE_DIR]);
    const diff = await runGit(this.worktreePath, ['diff', '--cached', '--quiet']);
    if (diff.exitCode === 0) return false;
    await git(this.worktreePath, ['commit', '--no-verify', '-m', message]);
    return true;
  }

  /** リモートの変更を取り込む。手元のコミットはその上に載せ直す */
  async pull(): Promise<PullResult> {
    if (!(await this.#hasRemote())) return 'no-remote';
    const heads = await git(this.worktreePath, ['ls-remote', '--heads', this.remote, STATE_BRANCH]);
    if (!heads) return 'no-remote';
    const before = await git(this.worktreePath, ['rev-parse', 'HEAD']);
    await git(this.worktreePath, ['fetch', this.remote, `${STATE_BRANCH}:refs/remotes/${this.remote}/${STATE_BRANCH}`]);
    const rebase = await runGit(this.worktreePath, ['rebase', `${this.remote}/${STATE_BRANCH}`]);
    if (rebase.exitCode !== 0) {
      await runGit(this.worktreePath, ['rebase', '--abort']);
      throw new GitError(['rebase', `${this.remote}/${STATE_BRANCH}`], rebase.stderr, rebase.exitCode);
    }
    const after = await git(this.worktreePath, ['rev-parse', 'HEAD']);
    return before === after ? 'up-to-date' : 'updated';
  }

  /** リモートに送る。先を越されていたら一度だけ取り込んでから送り直す */
  async push(): Promise<PushResult> {
    if (!(await this.#hasRemote())) return 'no-remote';
    const args = ['push', '--porcelain', '-u', this.remote, `${STATE_BRANCH}:${STATE_BRANCH}`];
    let r = await runGit(this.worktreePath, args);
    if (r.exitCode !== 0 && /rejected|non-fast-forward|fetch first/i.test(r.stdout + r.stderr)) {
      await this.pull();
      r = await runGit(this.worktreePath, args);
    }
    if (r.exitCode !== 0) throw new GitError(args, r.stderr || r.stdout, r.exitCode);
    return /\[up to date\]/.test(r.stdout) ? 'up-to-date' : 'pushed';
  }

  /** コミットして送る（定期保存・終了時に使う） */
  async save(message: string): Promise<{ committed: boolean; push: PushResult }> {
    const committed = await this.commit(message);
    const push = await this.push();
    return { committed, push };
  }
}
