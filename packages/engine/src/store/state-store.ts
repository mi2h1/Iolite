import { existsSync } from 'node:fs';
import { appendFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { git, GitError, runGit } from './git.ts';
import { redactDeep, redactText } from './redact.ts';
import { recreateWorktree, repairWorktree } from './worktree-repair.ts';

/** セーブデータを置くブランチ。コードの履歴とつながらない孤立ブランチにする */
export const STATE_BRANCH = 'iolite/state';
/** ブランチの中でセーブデータを置くフォルダ */
export const STATE_DIR = '.iolite';

/** 取り込みでぶつかったとき、リモート側（先に送った端末）を正とするファイル（データのフォルダからの相対） */
const REMOTE_WINS = ['lock.json'];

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
  /** データのあるブランチを取り出した worktree（作業フォルダ）の場所 */
  readonly worktreePath: string;
  /** worktree の中でデータを置くフォルダ（相対。空なら worktree のルート） */
  readonly dataDir: string;
  /** データのあるブランチ */
  readonly branch: string;
  readonly remote: string;
  /** git を使わず、この端末のフォルダにだけ置く（タスク用。commit・push は何もしない） */
  readonly local: boolean;
  readonly #knownSecrets: readonly string[];

  private constructor(worktreePath: string, dataDir: string, branch: string, remote: string, knownSecrets: readonly string[], local = false) {
    this.local = local;
    this.worktreePath = worktreePath;
    this.dataDir = dataDir;
    this.branch = branch;
    this.remote = remote;
    this.#knownSecrets = knownSecrets;
  }

  /** データを置くフォルダの絶対パス */
  get dataRoot(): string {
    return path.join(this.worktreePath, this.dataDir);
  }

  /**
   * 通常のリポジトリ（iolite-home など）をそのまま開く。今のブランチのルートにデータを置く。
   * コードの履歴と分ける必要がないリポジトリ用。
   */
  static async openFolder(options: StateStoreOptions): Promise<StateStore> {
    const root = path.resolve(await git(options.repoPath, ['rev-parse', '--show-toplevel']));
    const head = await runGit(root, ['symbolic-ref', '--short', 'HEAD']);
    const branch = head.exitCode === 0 ? head.stdout.trim() : 'main';
    return new StateStore(root, '', branch, options.remote ?? 'origin', options.knownSecrets ?? []);
  }

  /** git を使わない、この端末だけのフォルダとして開く */
  static async openLocal(dir: string): Promise<StateStore> {
    await mkdir(dir, { recursive: true });
    return new StateStore(path.resolve(dir), '', '', '', [], true);
  }

  /** state ブランチを用意して開く。なければリモートから取るか、新しく作る */
  static async open(options: StateStoreOptions): Promise<StateStore> {
    const remote = options.remote ?? 'origin';
    const commonDir = await git(options.repoPath, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
    const worktreePath = path.join(commonDir, 'iolite', 'state');
    const store = new StateStore(worktreePath, STATE_DIR, STATE_BRANCH, remote, options.knownSecrets ?? []);

    if (!(await store.#isStateWorktree())) {
      // フォルダの名前を変えたなどで、記録が古い場所を指していれば付け直す
      await repairWorktree(options.repoPath, worktreePath);
    }
    if (!(await store.#isStateWorktree())) {
      await store.#ensureBranch(options.repoPath);
      // 記録が失われていれば、中身を残して作り直す（-f：古い場所の記録が残っていても取り出す）
      await recreateWorktree(worktreePath, () => git(options.repoPath, ['worktree', 'add', '-f', worktreePath, STATE_BRANCH]));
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

  /** データのフォルダからの相対パスを、外に出られない絶対パスに変える */
  #resolve(relPath: string): string {
    const base = this.dataRoot;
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

  /** ファイルやフォルダを消す（なければ何もしない） */
  async remove(relPath: string): Promise<void> {
    await rm(this.#resolve(relPath), { force: true, recursive: true });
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
    if (this.local) return false;
    // このストアの worktree（state ブランチ・iolite-home）には Iolite のデータしかないので、全体を対象にする（.iolite がまだなくても失敗しない）
    await git(this.worktreePath, ['add', '-A']);
    const diff = await runGit(this.worktreePath, ['diff', '--cached', '--quiet']);
    if (diff.exitCode === 0) return false;
    await git(this.worktreePath, ['commit', '--no-verify', '-m', message]);
    return true;
  }

  /** リモートの変更を取り込む。手元のコミットはその上に載せ直す */
  async pull(): Promise<PullResult> {
    if (this.local) return 'no-remote';
    if (!(await this.#hasRemote())) return 'no-remote';
    const heads = await git(this.worktreePath, ['ls-remote', '--heads', this.remote, this.branch]);
    if (!heads) return 'no-remote';
    const head = async () => (await runGit(this.worktreePath, ['rev-parse', '-q', '--verify', 'HEAD'])).stdout.trim();
    const before = await head();
    const upstream = `${this.remote}/${this.branch}`;
    await git(this.worktreePath, ['fetch', this.remote, `${this.branch}:refs/remotes/${upstream}`]);
    if (!before) {
      // まだコミットがない（空のリポジトリを clone した直後など）：リモートに合わせる。手元のファイルはそのまま残す
      await git(this.worktreePath, ['reset', '-q', upstream]);
    } else {
      await this.#rebaseOnto(upstream);
    }
    return before === (await head()) ? 'up-to-date' : 'updated';
  }

  /**
   * 手元のコミットをリモートの上に載せ直す。未コミットの変更は一時的に退避して戻す。
   * リモート側を正とするファイル（ロック）がぶつかったらリモートを採る。それ以外がぶつかったら取り消してエラーにする。
   */
  async #rebaseOnto(upstream: string): Promise<void> {
    const cwd = this.worktreePath;
    let r = await runGit(cwd, ['-c', 'core.editor=true', 'rebase', '--autostash', upstream]);
    for (let guard = 0; r.exitCode !== 0 && guard < 50; guard++) {
      const conflicted = (await git(cwd, ['diff', '--name-only', '--diff-filter=U'])).split(/\r?\n/).filter(Boolean);
      const remoteWins = REMOTE_WINS.map((f) => (this.dataDir ? `${this.dataDir}/${f}` : f));
      const onlyRemoteWins = conflicted.length > 0 && conflicted.every((f) => remoteWins.includes(f));
      if (!onlyRemoteWins) {
        // 「ぶつかった」以外の理由で止まった（空のコミットなど）なら飛ばして続ける
        if (conflicted.length === 0 && /nothing to commit|No changes|empty/i.test(r.stdout + r.stderr)) {
          r = await runGit(cwd, ['-c', 'core.editor=true', 'rebase', '--skip']);
          continue;
        }
        await runGit(cwd, ['rebase', '--abort']);
        throw new GitError(['rebase', upstream], r.stderr || r.stdout, r.exitCode);
      }
      for (const file of conflicted) {
        // rebase 中の --ours は「載せ先」＝リモート側。リモートで消えていれば消す
        const take = await runGit(cwd, ['checkout', '--ours', '--', file]);
        if (take.exitCode === 0) await git(cwd, ['add', '--', file]);
        else await git(cwd, ['rm', '-q', '--', file]);
      }
      r = await runGit(cwd, ['-c', 'core.editor=true', 'rebase', '--continue']);
    }
    if (r.exitCode !== 0) {
      await runGit(cwd, ['rebase', '--abort']);
      throw new GitError(['rebase', upstream], r.stderr || r.stdout, r.exitCode);
    }
  }

  /** リモートに送る。先を越されていたら一度だけ取り込んでから送り直す */
  async push(): Promise<PushResult> {
    if (this.local) return 'no-remote';
    if (!(await this.#hasRemote())) return 'no-remote';
    // まだコミットがなければ送るものがない
    if ((await runGit(this.worktreePath, ['rev-parse', '-q', '--verify', 'HEAD'])).exitCode !== 0) return 'up-to-date';
    const args = ['push', '--porcelain', '-u', this.remote, `${this.branch}:${this.branch}`];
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
