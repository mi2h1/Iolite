/**
 * アイデアのスレッドから、新しいプロジェクト（リポジトリ）を作る。
 * GitHub にも作るときは GitHub CLI（gh）を使う（作者のアカウントに非公開で作る）。
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { git, runGit } from '../store/git.ts';
import { normalizeRepoUrl, originUrl } from './workspace.ts';

/** GitHub のリポジトリ名として使える名前か */
export function validateProjectName(name: string): string | undefined {
  if (!name) return '名前を入れてください';
  if (!/^[A-Za-z0-9._-]+$/.test(name)) return '名前に使えるのは英数字と . _ - だけです';
  if (name.startsWith('.') || name.length > 100) return 'この名前は使えません';
  return undefined;
}

function runGh(cwd: string, args: string[]): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn('gh', args, { cwd, windowsHide: true, env: { ...process.env, GH_PROMPT_DISABLED: '1' } });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => (err += d));
    child.on('error', (e) => reject(new Error(`GitHub CLI（gh）を起動できません: ${e.message}`)));
    child.on('close', (code) => resolve({ code, out, err }));
  });
}

export interface CreateRepoOptions {
  name: string;
  /** フォルダの名前（省くと name） */
  folder?: string;
  parentDir: string;
  /** README の説明（スレッドの目的など） */
  description: string;
  /** GitHub にも非公開で作る */
  github: boolean;
  /** 最初のコミットのメッセージ */
  commitMessage?: string;
}

/** 手元にリポジトリを作り、最初のコミットをする。github なら GitHub にも作って push する。作ったフォルダを返す */
export async function createRepository(options: CreateRepoOptions): Promise<string> {
  const problem = validateProjectName(options.name);
  if (problem) throw new Error(problem);
  const dir = path.join(options.parentDir, options.folder ?? options.name);
  if (existsSync(dir)) throw new Error(`同じ名前のフォルダがすでにあります: ${dir}`);

  await mkdir(dir, { recursive: true });
  await initRepository(dir, options);
  return dir;
}

/**
 * フォルダを git リポジトリにして、最初のコミットをする。
 * すでにファイルがあるフォルダでは中身に触れず、空のコミットだけを作る（コミットしてよいものかは分からないため）
 */
export async function initRepository(dir: string, options: Pick<CreateRepoOptions, 'name' | 'description' | 'github' | 'commitMessage'>): Promise<void> {
  if (options.github) {
    const problem = validateProjectName(options.name);
    if (problem) throw new Error(`GitHub のリポジトリ名にできません（${options.name}）：${problem}`);
  }
  const empty = (await readdir(dir)).length === 0;
  await git(dir, ['init', '-q', '-b', 'main']);
  if (empty) {
    await writeFile(path.join(dir, 'README.md'), `# ${options.name}\n${options.description.trim() ? `\n${options.description.trim()}\n` : ''}`, 'utf8');
    await git(dir, ['add', '-A']);
  }
  await git(dir, ['commit', '-q', '--allow-empty', '-m', options.commitMessage ?? '最初のコミット（Iolite から作成）']);

  if (options.github) await publishRepository(dir, options.name);
}

/** 手元のリポジトリを、GitHub に非公開で作って送る */
export async function publishRepository(dir: string, name: string): Promise<void> {
  const problem = validateProjectName(name);
  if (problem) throw new Error(`GitHub のリポジトリ名にできません（${name}）：${problem}`);
  // コミットが1つもないと送れない
  if ((await runGit(dir, ['rev-parse', '-q', '--verify', 'HEAD'])).exitCode !== 0) {
    await git(dir, ['commit', '-q', '--allow-empty', '-m', '最初のコミット（Iolite から作成）']);
  }
  const r = await runGh(dir, ['repo', 'create', name, '--private', '--source', '.', '--remote', 'origin', '--push']);
  if (r.code !== 0) {
    throw new Error(`GitHub にリポジトリを作れませんでした（手元のフォルダは作成済み: ${dir}）: ${(r.err || r.out).trim()}`);
  }
}

/** ブランチの名前として使えるか */
export function validateBranchName(name: string): string | undefined {
  if (!name) return 'ブランチ名を入れてください';
  const bad = !/^[\w./-]+$/.test(name) || /^[-/.]|[/.]$|\.\.|\/\/|\/\.|\.lock(\/|$)/.test(name) || name === 'HEAD';
  if (bad) return 'このブランチ名は使えません';
  if (name === 'iolite' || name.startsWith('iolite/')) return 'iolite/ で始まる名前は Iolite が使うため、使えません';
  return undefined;
}

/** プロジェクトにするフォルダの様子（選んだときに画面に出す） */
export interface FolderInfo {
  path: string;
  name: string;
  /** git リポジトリか（違えば、プロジェクトにするときに初期化する） */
  isRepo: boolean;
  /** 手元のブランチ（最近コミットした順）と、いまのブランチ */
  branches: string[];
  current?: string;
  /** GitHub などのリモート（origin）がある */
  hasRemote?: boolean;
  /** リポジトリではなく、中に別のリポジトリが入っている（まとめ用のフォルダなど。プロジェクトにはできない） */
  containsRepos?: boolean;
  /** コミットしていない変更がある（ほかのブランチには切り替えられない） */
  dirty: boolean;
}

export async function inspectFolder(folder: string): Promise<FolderInfo> {
  const dir = path.resolve(folder);
  const base = { path: dir, name: path.basename(dir) };
  const top = await runGit(dir, ['rev-parse', '--show-toplevel']);
  if (top.exitCode !== 0) {
    const children = await readdir(dir, { withFileTypes: true }).catch(() => []);
    const containsRepos = children.some((c) => c.isDirectory() && existsSync(path.join(dir, c.name, '.git')));
    return { ...base, isRepo: false, branches: [], dirty: false, ...(containsRepos ? { containsRepos } : {}) };
  }
  const root = path.resolve(top.stdout.trim());
  if (path.relative(await realpath(root), await realpath(dir)) !== '') {
    throw new Error(`別のリポジトリの中のフォルダです。${root} を選ぶか、リポジトリの外のフォルダを選んでください`);
  }
  const refs = await git(dir, ['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', 'refs/heads']);
  const head = await runGit(dir, ['symbolic-ref', '--short', '-q', 'HEAD']);
  const current = head.exitCode === 0 ? head.stdout.trim() : undefined;
  return {
    ...base,
    isRepo: true,
    branches: refs.split(/\r?\n/).filter((b) => b && !b.startsWith('iolite/')),
    ...(current ? { current } : {}),
    hasRemote: (await originUrl(dir)) !== undefined,
    dirty: (await git(dir, ['status', '--porcelain', '--untracked-files=no'])).trim() !== '',
  };
}

/** clone してよいリポジトリの URL か確かめ、フォルダの名前を返す（任意のコマンドを動かせる形や、鍵を書いた URL は断る） */
export function repoFolderName(url: string): string {
  const ok = /^https:\/\/[^\s/@]+\/\S+$/.test(url) || /^(ssh:\/\/)?git@[\w.-]+[:/]\S+$/.test(url);
  if (!ok) throw new Error('リポジトリの URL は https:// か git@ で始まるものだけ使えます（URL に鍵は書かないでください）');
  const name = url.replace(/\/+$/, '').replace(/\.git$/i, '').split(/[/:]/).at(-1) ?? '';
  const problem = validateProjectName(name);
  if (problem) throw new Error(`リポジトリの名前を読み取れません：${problem}`);
  return name;
}

/** リポジトリを clone して、できたフォルダを返す。同じリポジトリのフォルダがすでにあれば、それを使う */
export async function cloneRepository(url: string, parentDir: string): Promise<string> {
  const target = url.trim();
  const dir = path.join(parentDir, repoFolderName(target));
  if (existsSync(dir)) {
    const origin = await originUrl(dir).catch(() => undefined);
    if (origin && normalizeRepoUrl(origin) === normalizeRepoUrl(target)) return dir;
    throw new Error(`同じ名前のフォルダがすでにあります: ${dir}`);
  }
  await git(parentDir, ['clone', '-q', '--', target, dir]);
  return dir;
}
