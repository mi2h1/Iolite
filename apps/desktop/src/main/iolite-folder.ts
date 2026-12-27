/**
 * 「Iolite のフォルダ」の変更（アイデア・タスク・プロジェクト・セーブデータの置き場）。
 * 関連ファイルを移すときは、全部写して照合してから切り替え、元のフォルダはごみ箱へ移す。
 */
import { execFile } from 'node:child_process';
import { mkdir, rmdir } from 'node:fs/promises';
import path from 'node:path';
import {
  checkNewBase,
  claudeStoreDirFor,
  copyClaudeMemory,
  copyFolders,
  type CopyProgress,
  planRelocation,
  readLocalFolders,
  type RelocateItem,
  relinkOutside,
  writeLocalFolders,
} from '@iolite/engine';

type Source = Parameters<typeof planRelocation>[0];

export interface FolderChange {
  base: string;
  /** 一緒に移すもの（planRelocation の id）。空なら場所だけ変える */
  items: string[];
}

export interface FolderPlan {
  items: Pick<RelocateItem, 'id' | 'kind' | 'name' | 'from' | 'selected' | 'blocked'>[];
  /** この場所にできない理由 */
  problem?: string;
}

export interface FolderHooks {
  source(): Promise<Source>;
  /** 返答や裏の作業が続いている */
  working(): boolean;
  /** 同じフォルダを使う、もう1つの Iolite が開いていれば、その名前 */
  otherRunning(): Promise<string | undefined>;
  stop(): Promise<void>;
  start(): Promise<void>;
  /** 新しい場所を設定に書く（home はセーブデータも移したとき） */
  save(base: string, home?: string): void;
  localPathsFile: string;
  trash(folder: string): Promise<void>;
  onProgress(p: CopyProgress): void;
}

/** 同じ設定とフォルダを使う、もう1つの Iolite（リリース版と開発版）が開いているか */
export function otherIoliteRunning(): Promise<string | undefined> {
  const names = ['Iolite', 'Iolite Dev'].filter((n) => n.toLowerCase() !== path.parse(process.execPath).name.toLowerCase());
  const [command, args] = process.platform === 'win32' ? ['tasklist', ['/FO', 'CSV', '/NH']] : ['ps', ['-axo', 'comm=']];
  return new Promise((resolve) => {
    execFile(command as string, args as string[], { windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, out) => {
      const running = err ? [] : out.split(/\r?\n/).map((l) => path.basename(/^"([^"]+)"/.exec(l)?.[1] ?? l.trim()).replace(/\.exe$/i, ''));
      resolve(names.find((n) => running.includes(n)));
    });
  });
}

export async function folderPlan(hooks: FolderHooks, base: string): Promise<FolderPlan> {
  const source = await hooks.source();
  const problem = await checkNewBase(source, base);
  if (problem) return { items: [], problem };
  const items = await planRelocation(source, base);
  return { items: items.map(({ id, kind, name, from, selected, blocked }) => ({ id, kind, name, from, selected, ...(blocked ? { blocked } : {}) })) };
}

/** 場所を変える。ごみ箱へ移せずに残った、元のフォルダを返す */
export async function changeFolder(hooks: FolderHooks, change: FolderChange, signal: AbortSignal): Promise<{ left: string[] }> {
  if (hooks.working()) throw new Error('作業中のスレッドがあります。終わってから変更してください');
  const source = await hooks.source();
  const problem = await checkNewBase(source, change.base);
  if (problem) throw new Error(problem);
  const items = (await planRelocation(source, change.base)).filter((i) => change.items.includes(i.id));
  const blocked = items.find((i) => i.blocked);
  if (blocked) throw new Error(`「${blocked.name}」：${blocked.blocked}`);
  const moves = items.flatMap((i) => i.moves);
  if (moves.length > 0) {
    const other = await hooks.otherRunning();
    if (other) throw new Error(`${other} が開いています。終了してから、もう一度お試しください`);
  }

  await mkdir(change.base, { recursive: true });
  await hooks.stop();
  try {
    if (moves.length > 0) {
      await copyFolders(moves, { signal, onProgress: hooks.onProgress });
      const local = await readLocalFolders(hooks.localPathsFile);
      const paths = { ...local.paths };
      for (const i of items) if (i.kind === 'project') paths[i.id] = i.moves[0]!.to;
      await writeLocalFolders(hooks.localPathsFile, { paths, moves: [...local.moves, ...moves] });
    }
    hooks.save(change.base, items.find((i) => i.kind === 'home')?.moves[0]?.to);
  } finally {
    // 失敗・中止なら元の場所で、うまくいけば新しい場所で続ける
    await hooks.start();
  }
  await relinkOutside(moves);
  await copyClaudeMemory(moves, (cwd) => claudeStoreDirFor(cwd));

  const left: string[] = [];
  for (const { from } of moves) await hooks.trash(from).catch(() => left.push(from));
  // まとめていたフォルダは、空になったときだけ消える
  const parents = new Set(items.filter((i) => i.kind === 'tasks' || i.kind === 'ideas').flatMap((i) => i.moves.map((m) => path.dirname(m.from))));
  for (const dir of parents) await rmdir(dir).catch(() => undefined);
  return { left };
}
