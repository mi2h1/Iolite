/**
 * アイデアのスレッドから、新しいプロジェクト（リポジトリ）を作る。
 * GitHub にも作るときは GitHub CLI（gh）を使う（作者のアカウントに非公開で作る）。
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { git } from '../store/git.ts';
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
  const dir = path.join(options.parentDir, options.name);
  if (existsSync(dir)) throw new Error(`同じ名前のフォルダがすでにあります: ${dir}`);

  await mkdir(dir, { recursive: true });
  await git(dir, ['init', '-q', '-b', 'main']);
  await writeFile(path.join(dir, 'README.md'), `# ${options.name}\n\n${options.description.trim()}\n`, 'utf8');
  await git(dir, ['add', '-A']);
  await git(dir, ['commit', '-q', '-m', options.commitMessage ?? '最初のコミット（Iolite のアイデアから作成）']);

  if (options.github) {
    const r = await runGh(dir, ['repo', 'create', options.name, '--private', '--source', '.', '--remote', 'origin', '--push']);
    if (r.code !== 0) {
      throw new Error(`GitHub にリポジトリを作れませんでした（手元のフォルダは作成済み: ${dir}）: ${(r.err || r.out).trim()}`);
    }
  }
  return dir;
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
