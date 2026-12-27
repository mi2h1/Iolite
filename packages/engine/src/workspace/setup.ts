/**
 * 初回の設定（ウィザード）：必要なもの（git・gh・Claude Code）の確認と、作業フォルダの用意。
 * 作業フォルダの中に、端末どうしで共有するセーブデータ iolite-home を置き、新しいプロジェクトもここに作る。
 */
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { PROJECTS_FILE } from './workspace.ts';
import { type AgentAuthStatus, claudeAuthStatus } from '../agents/claude-code/auth.ts';
import { createRepository } from './new-project.ts';

export const HOME_REPO_NAME = 'iolite-home';
/** Iolite のフォルダの中での、セーブデータのフォルダの名前（GitHub のリポジトリは iolite-home のまま） */
export const HOME_FOLDER = 'data';

/** コマンドを動かして結果を返す（見つからなければ code は undefined） */
function run(file: string, args: string[], cwd?: string): Promise<{ code?: number; out: string; err: string }> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { cwd, timeout: 120_000, windowsHide: true, env: { ...process.env, GH_PROMPT_DISABLED: '1' } },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : undefined) : 0;
        resolve({ code, out: String(stdout), err: String(stderr) });
      },
    );
  });
}

export interface SetupTools {
  git: boolean;
  gh: { installed: boolean; loggedIn: boolean; login?: string };
  claude: AgentAuthStatus;
}

/** git・gh・Claude Code があるか、ログインしているか */
export async function checkTools(): Promise<SetupTools> {
  const [git, ghVersion, ghUser, claude] = await Promise.all([
    run('git', ['--version']),
    run('gh', ['--version']),
    run('gh', ['api', 'user', '--jq', '.login']),
    claudeAuthStatus(),
  ]);
  const login = ghUser.code === 0 ? ghUser.out.trim() : undefined;
  return {
    git: git.code === 0,
    gh: { installed: ghVersion.code === 0, loggedIn: !!login, ...(login ? { login } : {}) },
    claude,
  };
}

/** GitHub に自分の iolite-home があるか（ほかの端末ですでに使っているか） */
export async function findRemoteHome(login: string): Promise<string | undefined> {
  const r = await run('gh', ['repo', 'view', `${login}/${HOME_REPO_NAME}`, '--json', 'url', '--jq', '.url']);
  return r.code === 0 && r.out.trim() ? r.out.trim() : undefined;
}

/** 作業フォルダの中の、セーブデータの場所。前の名前（iolite-home）のものがあれば、それを使う */
export function homePathIn(base: string): string {
  const old = path.join(base, HOME_REPO_NAME);
  return existsSync(path.join(old, '.git')) ? old : path.join(base, HOME_FOLDER);
}

/** Iolite のセーブデータのリポジトリか（data はありふれた名前なので、別のリポジトリと取り違えないように中身を見る） */
function isHome(folder: string): boolean {
  if (!existsSync(path.join(folder, '.git'))) return false;
  if (path.basename(folder) === HOME_REPO_NAME || existsSync(path.join(folder, PROJECTS_FILE))) return true;
  try {
    return readFileSync(path.join(folder, 'README.md'), 'utf8').startsWith(`# ${HOME_REPO_NAME}`);
  } catch {
    return false;
  }
}

/** 作業フォルダの中に、すでに iolite-home があるか */
export function hasLocalHome(base: string): boolean {
  return isHome(homePathIn(base));
}

export type SetupMode =
  /** 作業フォルダにある iolite-home を使う */
  | 'existing'
  /** GitHub の iolite-home を clone する */
  | 'clone'
  /** 新しく作る（github なら GitHub に非公開で作る） */
  | 'create';

/** 作業フォルダを用意し、iolite-home の場所を返す */
export async function prepareWorkspace(options: {
  base: string;
  mode: SetupMode;
  github?: boolean;
  login?: string;
}): Promise<string> {
  const home = homePathIn(options.base);
  await mkdir(options.base, { recursive: true });
  if (options.mode === 'existing') {
    if (!hasLocalHome(options.base)) throw new Error(`セーブデータが見つかりません：${home}`);
    return home;
  }
  if (existsSync(home)) throw new Error(`すでに同じ名前のフォルダがあります：${home}`);
  if (options.mode === 'clone') {
    if (!options.login) throw new Error('GitHub にログインしていないため、clone できません');
    const r = await run('gh', ['repo', 'clone', `${options.login}/${HOME_REPO_NAME}`, home]);
    if (r.code !== 0) throw new Error(`iolite-home を clone できませんでした：${(r.err || r.out).trim()}`);
    return home;
  }
  return createRepository({
    parentDir: options.base,
    name: HOME_REPO_NAME,
    folder: HOME_FOLDER,
    description: 'Iolite のワークスペース（端末どうしで共有するセーブデータ）',
    github: !!options.github,
    commitMessage: '最初のコミット（Iolite の初期設定で作成）',
  });
}
