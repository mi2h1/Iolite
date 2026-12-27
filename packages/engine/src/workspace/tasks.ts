/**
 * タスク（この端末だけの、単発・繰り返しの作業）のフォルダ。
 * 作者がフォルダを選ばなければ、Iolite のフォルダの「tasks」の中に作る。
 */
import { existsSync } from 'node:fs';
import { cp, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { git, runGit } from '../store/git.ts';

/** 自動で作るフォルダの置き場 */
export const taskBase = (base: string) => path.join(base, 'tasks');

/**
 * タスクの名前から、フォルダの名前を作る。文字と数字だけを残し、ほかは - にする
 * （空白や拡張子のようなものが入ると、エージェントがフォルダをファイルと読み違えて別の場所に保存することがある）
 */
export function taskFolderName(title: string, date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const words = title.replace(/[^\p{L}\p{M}\p{N}ー]+/gu, '-').replace(/^-/, '');
  const name = [...words].slice(0, 20).join('').replace(/-$/, '');
  return name ? `${day}_${name}` : day;
}

/** 自動のフォルダを作って、その場所を返す（同じ名前があれば番号を付ける） */
export async function createTaskFolder(base: string, title: string): Promise<string> {
  await mkdir(base, { recursive: true });
  const name = taskFolderName(title);
  for (let n = 1; ; n++) {
    const dir = path.join(base, n === 1 ? name : `${name} (${n})`);
    try {
      await mkdir(dir);
      return dir;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
  }
}

/** タスクの名前を、そのままフォルダの名前にできるか */
export function validateTaskName(name: string): string | undefined {
  if (!name) return '名前を入れてください';
  // eslint-disable-next-line no-control-regex
  if (/[<>:"/\\|?*\u0000-\u001f]/.test(name)) return '\\ / : * ? " < > | は使えません';
  if (/^\.|[. ]$/.test(name) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name) || name.length > 80) return 'この名前は使えません';
  return undefined;
}

/** 名前を決めて、タスクのフォルダを作る */
export async function createNamedTaskFolder(base: string, name: string): Promise<string> {
  const problem = validateTaskName(name);
  if (problem) throw new Error(problem);
  await mkdir(base, { recursive: true });
  const dir = path.join(base, name);
  try {
    await mkdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    throw new Error(`同じ名前のフォルダがすでにあります：${dir}`, { cause: err });
  }
  return dir;
}

/** base の中のフォルダか */
export function isInside(base: string, folder: string): boolean {
  const rel = path.relative(base, folder);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** 自動のフォルダに作ったファイルを、新しいプロジェクトのフォルダに写す（git の記録は写さない。元のファイルは残す） */
export async function copyTaskFiles(from: string, to: string): Promise<void> {
  const root = path.resolve(from);
  await cp(root, to, { recursive: true, force: true, filter: (src) => path.resolve(src) !== path.join(root, '.git') });
}

/** フォルダのブランチを切り替える。コミットしていない変更があるときは断る */
export async function switchFolderBranch(dir: string, branch: string): Promise<void> {
  if (!/^[\w./-]+$/.test(branch) || branch.startsWith('-')) throw new Error(`ブランチの名前が正しくありません：${branch}`);
  const dirty = (await git(dir, ['status', '--porcelain', '--untracked-files=no'])).trim();
  if (dirty) throw new Error('コミットしていない変更があるため、切り替えません。コミットするか、変更を片付けてから切り替えてください');
  try {
    await git(dir, ['switch', branch]);
  } catch (err) {
    throw new Error(`${branch} に切り替えられませんでした：${(err as Error).message}`, { cause: err });
  }
}

/** フォルダが git リポジトリ（の中）か */
export async function isGitFolder(dir: string): Promise<boolean> {
  return existsSync(dir) && (await runGit(dir, ['rev-parse', '--is-inside-work-tree'])).stdout.trim() === 'true';
}
