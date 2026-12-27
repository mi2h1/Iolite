/**
 * Iolite のフォルダ（セーブデータ・アイデア・タスク・プロジェクトの置き場）を、別の場所へ移す。
 * - 仮の名前（.iolite-copying）へコピーして照合し、全部そろってから正式な名前にする。失敗・中止したら元のまま
 * - 元のフォルダはここでは消さない（切り替えたあとに、呼び出し側がごみ箱へ移す）
 * - 絶対パスを持つもの（ジャンクション、git worktree の記録）は、新しい場所に付け替える
 */
import * as nodeFs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { runGit } from '../store/git.ts';
import { HOME_REPO_NAME } from './setup.ts';

/** Electron の fs は .asar をフォルダのように見せるので、ファイルのまま写せる元の fs を使う */
const fs: typeof nodeFs = process.versions['electron'] ? (createRequire(import.meta.url)('original-fs') as typeof nodeFs) : nodeFs;
const { existsSync } = fs;
const { copyFile, cp, lstat, mkdir, open, readdir, readFile, readlink, rename, rm, stat, statfs, symlink, utimes } = fs.promises;

/** 移した（copy なら写した）フォルダの、前の場所と新しい場所 */
export interface FolderMove {
  from: string;
  to: string;
  /** 元のフォルダも残して使う（プロジェクトに追加するときのコピー） */
  copy?: boolean;
}

export const projectsBase = (base: string) => path.join(base, 'projects');
export const ideasBase = (base: string) => path.join(base, 'ideas');

const COPYING = '.iolite-copying';
/** 同時にコピーするファイルの数 */
const WORKERS = 12;

const fold = (p: string) => (process.platform === 'linux' ? p : p.toLowerCase());

/** p が folder そのものか、その中なら、folder からの相対パス（そのものなら空文字） */
export function relativeInside(folder: string, p: string): string | undefined {
  const rel = path.relative(folder, p);
  return rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) ? undefined : rel;
}

/** 前の場所のパスを、新しい場所のパスにする（移したものになければ undefined） */
export function mapPath(p: string, moves: readonly FolderMove[]): string | undefined {
  // 入れ子なら、内側のもの（パスの長いもの）を優先する
  let best: { to: string; length: number } | undefined;
  for (const m of moves) {
    const rel = relativeInside(m.from, p);
    if (rel !== undefined && (!best || m.from.length > best.length)) best = { to: path.join(m.to, rel), length: m.from.length };
  }
  return best?.to;
}

// ---- 移すものを決める ----

export type RelocateKind = 'home' | 'project' | 'tasks' | 'ideas';

export interface RelocateItem {
  id: string;
  kind: RelocateKind;
  name: string;
  /** いまの場所（画面に出す） */
  from: string;
  /** 一緒に移すフォルダ（プロジェクトなら、同じ場所にある worktree も） */
  moves: FolderMove[];
  /** 最初から選んでおく */
  selected: boolean;
  /** 移せない理由 */
  blocked?: string;
}

export interface RelocateSource {
  /** いまのフォルダ */
  base: string;
  homePath: string;
  projects: readonly { id: string; name: string; path: string }[];
  /** アイデアの作業フォルダが入っている、前の置き場（一時フォルダ） */
  oldIdeas?: string;
  /** 動いているアプリの実行ファイル（これが入ったフォルダは移せない） */
  appPath?: string;
}

async function childFolders(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name));
  } catch {
    return [];
  }
}

/** リポジトリに付いている worktree の場所（自分は除く） */
async function linkedWorktrees(repo: string): Promise<string[]> {
  // リポジトリの途中のフォルダなら、外側のリポジトリのものは見ない
  if (!existsSync(path.join(repo, '.git'))) return [];
  const r = await runGit(repo, ['worktree', 'list', '--porcelain']);
  if (r.exitCode !== 0) return [];
  return r.stdout
    .split(/\r?\n/)
    .filter((l) => l.startsWith('worktree '))
    .map((l) => path.resolve(l.slice('worktree '.length)))
    .slice(1);
}

const isFile = async (p: string) => (await stat(p).catch(() => undefined))?.isFile() === true;

/** 新しいフォルダにできるか。できなければ理由 */
export async function checkNewBase(source: RelocateSource, base: string): Promise<string | undefined> {
  if (!path.isAbsolute(base)) return 'フォルダの場所が正しくありません';
  if (fold(path.resolve(base)) === fold(path.resolve(source.base))) return 'いまと同じフォルダです';
  const inside = [source.homePath, ...source.projects.map((p) => p.path)].find((p) => relativeInside(p, base) !== undefined);
  if (inside) return `「${path.basename(inside)}」の中は選べません`;
  const there = await stat(base).catch(() => undefined);
  if (there && !there.isDirectory()) return 'フォルダではありません';
  if (there && (await runGit(base, ['rev-parse', '--show-toplevel'])).exitCode === 0) return 'git リポジトリの中は選べません';
  return undefined;
}

/** 新しい場所へ移すものの一覧 */
export async function planRelocation(source: RelocateSource, base: string): Promise<RelocateItem[]> {
  const items: RelocateItem[] = [
    {
      id: 'home',
      kind: 'home',
      name: 'セーブデータ',
      from: source.homePath,
      moves: [{ from: source.homePath, to: path.join(base, HOME_REPO_NAME) }],
      selected: true,
    },
  ];
  const group = async (id: 'tasks' | 'ideas', name: string, dirs: string[]) => {
    const folders = (await Promise.all(dirs.map(childFolders))).flat();
    const filled: string[] = [];
    for (const f of folders) if (id === 'tasks' || (await readdir(f)).length > 0) filled.push(f);
    if (filled.length === 0) return;
    items.push({
      id,
      kind: id,
      name,
      from: path.dirname(filled[0]!),
      moves: filled.map((f) => ({ from: f, to: path.join(base, id, path.basename(f)) })),
      selected: true,
    });
  };
  await group('ideas', 'アイデアのファイル', [ideasBase(source.base), ...(source.oldIdeas ? [source.oldIdeas] : [])]);
  // 「タスク」は、名前を tasks に変える前に作ったもの
  await group('tasks', 'タスクのフォルダ', [path.join(source.base, 'tasks'), path.join(source.base, 'タスク')]);

  for (const p of source.projects) {
    const to = path.join(projectsBase(base), path.basename(p.path));
    const moves: FolderMove[] = [{ from: p.path, to }];
    for (const tree of await linkedWorktrees(p.path)) {
      // 中にあるものは一緒に移る。Iolite のフォルダの外にあるものは動かさず、記録だけ付け替える
      if (relativeInside(p.path, tree) !== undefined || relativeInside(source.base, tree) === undefined || !existsSync(tree)) continue;
      const rel = path.relative(path.dirname(p.path), tree);
      if (!rel.startsWith('..')) moves.push({ from: tree, to: path.join(projectsBase(base), rel) });
    }
    items.push({
      id: p.id,
      kind: 'project',
      name: p.name,
      from: p.path,
      moves,
      selected: relativeInside(source.base, p.path) !== undefined,
      ...((await isFile(path.join(p.path, '.git'))) ? { blocked: 'ほかのリポジトリの worktree のため、移動できません' } : {}),
    });
  }

  // 行き先がぶつかるもの、動いているアプリが入ったものは移せない
  const taken = new Set<string>();
  for (const item of items) {
    for (const m of item.moves) {
      if (source.appPath && relativeInside(m.from, source.appPath) !== undefined) item.blocked ??= 'このアプリが入っているため、起動中は移動できません';
      if (existsSync(m.to) || taken.has(fold(m.to))) item.blocked ??= `移動先に「${path.basename(m.to)}」がすでにあります`;
      taken.add(fold(m.to));
    }
    if (item.blocked) item.selected = false;
  }
  return items;
}

// ---- コピー ----

export interface CopyProgress {
  phase: 'copy' | 'verify';
  /** 終わったファイルの数と、全部の数 */
  done: number;
  total: number;
  bytes: number;
  totalBytes: number;
}

export interface CopyOptions {
  onProgress?: (p: CopyProgress) => void;
  signal?: AbortSignal;
}

interface Entry {
  type: 'dir' | 'file' | 'link';
  size: number;
  mtimeMs: number;
}

/** 決まった数だけ同時に動かす。1つでも失敗したら、残りは始めない */
async function each<T>(items: readonly T[], run: (item: T) => Promise<void>, signal?: AbortSignal): Promise<void> {
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (next < items.length && !failed) {
      signal?.throwIfAborted();
      const item = items[next++]!;
      try {
        await run(item);
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  };
  const results = await Promise.allSettled(Array.from({ length: Math.min(WORKERS, items.length) }, worker));
  const bad = results.find((r) => r.status === 'rejected');
  if (bad) throw bad.reason;
}

/** フォルダの中身を全部調べる（リンクの先へは入らない） */
async function scan(root: string, signal?: AbortSignal): Promise<Map<string, Entry>> {
  const found = new Map<string, Entry>();
  let level = [''];
  while (level.length > 0) {
    const nextLevel: string[] = [];
    await each(
      level,
      async (rel) => {
        for (const e of await readdir(path.join(root, rel), { withFileTypes: true })) {
          const at = path.join(rel, e.name);
          if (e.isSymbolicLink()) found.set(at, { type: 'link', size: 0, mtimeMs: 0 });
          else if (e.isDirectory()) {
            found.set(at, { type: 'dir', size: 0, mtimeMs: 0 });
            nextLevel.push(at);
          } else if (e.isFile()) {
            const s = await lstat(path.join(root, at));
            found.set(at, { type: 'file', size: s.size, mtimeMs: s.mtimeMs });
          }
          // ソケットなど、写せないものは飛ばす
        }
      },
      signal,
    );
    level = nextLevel;
  }
  return found;
}

/** リンクを作り直す。移したフォルダの中を指していたら、新しい場所を指すようにする */
async function copyLink(from: string, to: string, moves: readonly FolderMove[]): Promise<void> {
  const raw = await readlink(from);
  const target = path.isAbsolute(raw) ? (mapPath(path.resolve(raw), moves) ?? raw) : raw;
  await rm(to, { recursive: true, force: true });
  if (process.platform !== 'win32') return symlink(target, to);
  const real = await stat(from).catch(() => undefined);
  if (real?.isFile()) {
    // ファイルのリンクは権限がないと作れないので、そのときは中身を写す
    await symlink(target, to, 'file').catch(() => copyFile(from, to));
    return;
  }
  if (path.isAbsolute(raw)) return symlink(target, to, 'junction');
  const absolute = path.resolve(path.dirname(from), raw);
  await symlink(target, to, 'dir').catch(() => symlink(mapPath(absolute, moves) ?? absolute, to, 'junction'));
}

interface CopyState {
  move: FolderMove;
  /** 仮の置き場 */
  temp: string;
  copied: Map<string, Entry>;
}

const same = (a: Entry | undefined, b: Entry) => a?.type === b.type && a.size === b.size && a.mtimeMs === b.mtimeMs;

/** 仮の名前へ写し、照合する。写している間に変わったファイルは写し直す */
async function copyAll(states: readonly CopyState[], moves: readonly FolderMove[], options: CopyOptions): Promise<void> {
  const { signal, onProgress } = options;
  const p: CopyProgress = { phase: 'copy', done: 0, total: 0, bytes: 0, totalBytes: 0 };
  let last = 0;
  const report = (force = false) => {
    if (!force && Date.now() - last < 200) return;
    last = Date.now();
    onProgress?.({ ...p });
  };
  for (let round = 0; ; round++) {
    const work: { state: CopyState; rel: string; entry: Entry }[] = [];
    for (const state of states) {
      const now = await scan(state.move.from, signal);
      for (const rel of [...state.copied.keys()]) {
        if (now.get(rel)?.type === state.copied.get(rel)?.type) continue;
        await rm(path.join(state.temp, rel), { recursive: true, force: true });
        state.copied.delete(rel);
      }
      for (const [rel, entry] of now) if (!same(state.copied.get(rel), entry)) work.push({ state, rel, entry });
    }
    if (work.length === 0) break;
    if (round >= 4) {
      const first = work[0]!;
      throw new Error(`コピー中に変更され続けているファイルがあります。使っているアプリを終了してから、もう一度お試しください：${path.join(first.state.move.from, first.rel)}`);
    }
    const files = work.filter((w) => w.entry.type === 'file');
    p.total += files.length;
    p.totalBytes += files.reduce((n, w) => n + w.entry.size, 0);
    if (round === 0) await checkSpace(states, p.totalBytes);
    report(true);
    // フォルダは浅いものから先に作る（scan の順がそうなっている）
    for (const w of work) if (w.entry.type === 'dir') await mkdir(path.join(w.state.temp, w.rel), { recursive: true });
    await each(
      work.filter((w) => w.entry.type !== 'dir'),
      async ({ state, rel, entry }) => {
        const from = path.join(state.move.from, rel);
        const to = path.join(state.temp, rel);
        try {
          if (entry.type === 'link') await copyLink(from, to, moves);
          else {
            // 読み取り専用のファイル（git の中身など）は、上書きできないので消してから写す
            if (state.copied.has(rel)) await rm(to, { force: true });
            await copyFile(from, to);
            const at = new Date(entry.mtimeMs);
            if (process.platform !== 'win32') await utimes(to, at, at);
          }
        } catch (err) {
          // 写す前に消えたものは、次の見直しで外れる
          if ((err as NodeJS.ErrnoException).code === 'ENOENT' && !existsSync(from)) return;
          throw new Error(`コピーできませんでした：${from}（${(err as Error).message}）`, { cause: err });
        }
        state.copied.set(rel, entry);
        if (entry.type === 'file') {
          p.done++;
          p.bytes += entry.size;
          report();
        }
      },
      signal,
    );
    for (const w of work) if (w.entry.type === 'dir') w.state.copied.set(w.rel, w.entry);
  }

  const files = states.flatMap((s) => [...s.copied].filter(([, e]) => e.type === 'file').map(([rel, e]) => ({ at: path.join(s.temp, rel), size: e.size })));
  Object.assign(p, { phase: 'verify', done: 0, total: files.length });
  report(true);
  await each(
    files,
    async (f) => {
      const s = await lstat(f.at).catch(() => undefined);
      if (s?.size !== f.size) throw new Error(`コピーの照合に失敗しました：${f.at}`);
      p.done++;
      report();
    },
    signal,
  );
  report(true);
}

async function checkSpace(states: readonly CopyState[], needed: number): Promise<void> {
  const s = await statfs(path.dirname(states[0]!.temp)).catch(() => undefined);
  if (s && s.bavail * s.bsize < needed * 1.05) {
    throw new Error(`移動先の空き容量が足りません（必要 ${(needed / 1e9).toFixed(1)} GB、空き ${((s.bavail * s.bsize) / 1e9).toFixed(1)} GB）`);
  }
}

// ---- git worktree の付け替え ----

/** あるファイルの中身を書き換える（Windows の隠しファイル（worktree の .git）は、作り直す開き方だと断られる） */
async function rewrite(file: string, text: string): Promise<void> {
  const handle = await open(file, 'r+');
  try {
    await handle.truncate(0);
    await handle.write(text, 0, 'utf8');
  } finally {
    await handle.close();
  }
}

/** .git/worktrees の記録を新しい場所にする。写しただけのとき（dropOutside）は、元のリポジトリの worktree の記録を外す */
async function fixWorktreeRecords(repo: string, moves: readonly FolderMove[], dropOutside: boolean): Promise<void> {
  for (const record of await childFolders(path.join(repo, '.git', 'worktrees'))) {
    const file = path.join(record, 'gitdir');
    const old = (await readFile(file, 'utf8').catch(() => '')).trim();
    if (!old) continue;
    // 相対パスの記録は、一緒に写したものならそのまま使える
    if (!path.isAbsolute(old) && relativeInside(repo, path.resolve(record, old)) !== undefined) continue;
    const next = path.isAbsolute(old) ? mapPath(path.resolve(old), moves) : undefined;
    if (next) await rewrite(file, `${next.replaceAll('\\', '/')}\n`);
    else if (dropOutside) await rm(record, { recursive: true, force: true });
  }
}

/** worktree の側（.git というファイル）が指すリポジトリを、新しい場所にする */
async function fixWorktreeLink(tree: string, moves: readonly FolderMove[]): Promise<void> {
  const file = path.join(tree, '.git');
  if (!(await isFile(file))) return;
  const old = /^gitdir:\s*(.+)$/m.exec(await readFile(file, 'utf8'))?.[1]?.trim();
  const next = old && path.isAbsolute(old) ? mapPath(path.resolve(old), moves) : undefined;
  if (next) await rewrite(file, `gitdir: ${next.replaceAll('\\', '/')}\n`);
}

/** ウイルス対策などが一瞬つかんでいることがあるので、少し待ってやり直す */
async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let n = 0; ; n++) {
    try {
      return await rename(from, to);
    } catch (err) {
      if (n >= 9) throw err;
      await new Promise((r) => setTimeout(r, 300));
    }
  }
}

/**
 * フォルダを新しい場所へ写す。全部そろうまで、いまのフォルダには書き込まない。
 * 失敗・中止したら、写しかけを片付けてからエラーにする
 */
export async function copyFolders(moves: readonly FolderMove[], options: CopyOptions = {}): Promise<void> {
  const states: CopyState[] = moves.map((move) => ({ move, temp: `${move.to}${COPYING}`, copied: new Map() }));
  const placed: string[] = [];
  try {
    for (const { move, temp } of states) {
      if (existsSync(move.to)) throw new Error(`移動先に同じ名前のフォルダがあります：${move.to}`);
      // 前に途中で終わった写しかけ（Iolite だけが付ける名前）は作り直す
      await rm(temp, { recursive: true, force: true });
      await mkdir(temp, { recursive: true });
    }
    await copyAll(states, moves, options);
    options.signal?.throwIfAborted();
    for (const { move, temp } of states) {
      await renameWithRetry(temp, move.to);
      placed.push(move.to);
    }
    for (const { from, to, copy } of moves) {
      await fixWorktreeLink(to, moves);
      await fixWorktreeRecords(to, moves, copy === true);
      // 中にある worktree（作業場所や、Iolite の記録の置き場）
      for (const tree of await linkedWorktrees(to)) if (relativeInside(to, tree) !== undefined) await fixWorktreeLink(tree, moves);
      if (!existsSync(path.join(from, '.git'))) continue;
      const [before, after] = await Promise.all([from, to].map((d) => runGit(d, ['rev-parse', 'HEAD'])));
      if (before!.exitCode === 0 && before!.stdout !== after!.stdout) throw new Error(`コピーしたリポジトリを確認できませんでした：${to}`);
    }
  } catch (err) {
    for (const dir of [...placed, ...states.map((s) => s.temp)]) await rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
    if (options.signal?.aborted) throw new Error('中止しました。フォルダは元のままです', { cause: err });
    throw err;
  }
}

/** 切り替えたあと：動かさなかった worktree が、新しい場所のリポジトリを指すようにする */
export async function relinkOutside(moves: readonly FolderMove[]): Promise<void> {
  for (const { to } of moves) {
    for (const tree of await linkedWorktrees(to)) {
      if (moves.some((m) => relativeInside(m.to, tree) !== undefined)) continue;
      await fixWorktreeLink(tree, moves).catch(() => undefined);
    }
  }
}

/** Claude Code がフォルダごとに持つメモリーを、新しい場所でも読めるように写す（すでにあれば触らない） */
export async function copyClaudeMemory(moves: readonly FolderMove[], storeDir: (cwd: string) => string): Promise<void> {
  for (const { from, to } of moves) {
    const src = path.join(storeDir(from), 'memory');
    const dest = path.join(storeDir(to), 'memory');
    if (existsSync(src) && !existsSync(dest)) await cp(src, dest, { recursive: true }).catch(() => undefined);
  }
}
