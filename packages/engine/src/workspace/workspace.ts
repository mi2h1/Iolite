/**
 * ワークスペース（専用リポジトリ iolite-home、引継書 5.5）。
 * - projects.json：プロジェクト一覧（どの端末でも同じ。リポジトリの URL・表示名・1行要約）
 * - inbox/threads/：アイデアのスレッド
 * - タスク：この端末だけのスレッド。iolite-home ではなく端末ローカルのフォルダに置き、同期しない
 * - lock.json：ワークスペースのロック（アイデアとプロジェクト一覧の書き込みを1台に絞る）
 * プロジェクトのフォルダの場所は端末ごとに違うので、端末ローカルのファイルに分けて置く。
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { git, runGit } from '../store/git.ts';
import { StateStore } from '../store/state-store.ts';
import { mapPath, type FolderMove } from './relocate.ts';

export const INBOX_ID = 'inbox';
export const INBOX_NAME = 'アイデア';
export const TASKS_ID = 'tasks';
export const TASKS_NAME = 'タスク';
export const PROJECTS_FILE = 'projects.json';

/** projects.json の1件 */
export interface WorkspaceProject {
  id: string;
  name: string;
  /** リポジトリの URL（ローカルだけのリポジトリにはない） */
  repoUrl?: string;
  /** 1行の説明 */
  summary?: string;
  addedAt: string;
}

/** 画面に出すプロジェクト一覧の1件 */
export interface ProjectListing {
  id: string;
  name: string;
  kind: 'inbox' | 'task' | 'project';
  repoUrl?: string;
  summary?: string;
  /** この端末でのフォルダ。この端末にまだなければ undefined */
  path?: string;
  /** 覚えていたフォルダが見つからない（名前を変えた・移したなど） */
  pathMissing?: boolean;
}

/** リポジトリの URL を、端末によらない形にそろえる（https・ssh・末尾の .git の違いを吸収） */
export function normalizeRepoUrl(url: string): string {
  let u = url.trim();
  const ssh = /^[\w.-]+@([^:]+):(.+)$/.exec(u); // git@github.com:owner/repo.git
  if (ssh) u = `${ssh[1]}/${ssh[2]}`;
  u = u.replace(/^[a-z+]+:\/\//i, '').replace(/^[^@/]+@/, '');
  return u.replace(/\.git$/i, '').replace(/\/+$/, '').toLowerCase();
}

/** プロジェクトの ID。URL があれば URL から（どの端末でも同じ）、なければこの端末のパスから */
export function projectIdFor(repoUrl: string | undefined, localPath: string): string {
  const key = repoUrl ? `url:${normalizeRepoUrl(repoUrl)}` : `path:${path.resolve(localPath).toLowerCase()}`;
  return createHash('sha1').update(key).digest('hex').slice(0, 12);
}

export async function originUrl(repo: string): Promise<string | undefined> {
  const r = await runGit(repo, ['remote', 'get-url', 'origin']);
  return r.exitCode === 0 && r.stdout.trim() ? r.stdout.trim() : undefined;
}

/** 端末ローカルのファイル（project-paths.json）の中身 */
export interface LocalFolders {
  /** プロジェクトの ID → この端末でのフォルダ */
  paths: Record<string, string>;
  /** これまでに移した・写したフォルダ（古い順） */
  moves: FolderMove[];
}

export async function readLocalFolders(file: string): Promise<LocalFolders> {
  try {
    const data = JSON.parse(await readFile(file, 'utf8')) as Partial<LocalFolders>;
    return { paths: data.paths ?? {}, moves: Array.isArray(data.moves) ? data.moves : [] };
  } catch {
    return { paths: {}, moves: [] };
  }
}

export async function writeLocalFolders(file: string, data: LocalFolders): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(data.moves.length > 0 ? data : { paths: data.paths }, null, 2), 'utf8');
}

export class Workspace {
  readonly homePath: string;
  readonly store: StateStore;
  /** タスクの記録の置き場（この端末だけ） */
  readonly tasks: StateStore;
  readonly #localFile: string;
  /** これまでに移した・写したフォルダ（古い順） */
  #moves: FolderMove[] = [];

  private constructor(homePath: string, store: StateStore, tasks: StateStore, localFile: string) {
    this.tasks = tasks;
    this.homePath = homePath;
    this.store = store;
    this.#localFile = localFile;
  }

  /**
   * iolite-home を開く。
   * @param localPathsFile プロジェクトのフォルダの場所を書いた端末ローカルのファイル
   * @param tasksDir タスクの記録の置き場。省くと localPathsFile の隣の tasks
   */
  static async open(options: { homePath: string; localPathsFile: string; tasksDir?: string }): Promise<Workspace> {
    if (!existsSync(options.homePath)) {
      throw new Error(`ワークスペース（iolite-home）が見つかりません。${options.homePath} に clone してから起動し直してください`);
    }
    const store = await StateStore.openFolder({ repoPath: options.homePath });
    const tasks = await StateStore.openLocal(options.tasksDir ?? path.join(path.dirname(options.localPathsFile), 'tasks'));
    const ws = new Workspace(store.worktreePath, store, tasks, options.localPathsFile);
    ws.#moves = (await ws.#local()).moves;
    return ws;
  }

  async projects(): Promise<WorkspaceProject[]> {
    const data = await this.store.readJson<{ projects?: WorkspaceProject[] }>(PROJECTS_FILE);
    return Array.isArray(data?.projects) ? data.projects : [];
  }

  async #saveProjects(projects: WorkspaceProject[]): Promise<void> {
    await this.store.writeJson(PROJECTS_FILE, { projects });
  }

  #local(): Promise<LocalFolders> {
    return readLocalFolders(this.#localFile);
  }

  async localPaths(): Promise<Record<string, string>> {
    return (await this.#local()).paths;
  }

  async #setLocalPath(id: string, folder: string): Promise<void> {
    const local = await this.#local();
    await writeLocalFolders(this.#localFile, { ...local, paths: { ...local.paths, [id]: folder } });
  }

  /** フォルダを写したことを覚える（元のフォルダのセッションを取り込めるように） */
  async addMove(move: FolderMove): Promise<void> {
    const local = await this.#local();
    this.#moves = [...local.moves, move];
    await writeLocalFolders(this.#localFile, { ...local, moves: this.#moves });
  }

  /** 覚えていた場所を、いまの場所にする（あとから移したフォルダなら、移した先） */
  currentPath(folder: string): string {
    let at = folder;
    for (const m of this.#moves) {
      const next = m.copy ? undefined : mapPath(at, [m]);
      if (next && existsSync(next)) at = next;
    }
    return at;
  }

  /** そのフォルダの、移す・写す前の場所（新しい順） */
  earlierPaths(folder: string): string[] {
    const out: string[] = [];
    let at = folder;
    for (const m of [...this.#moves].reverse()) {
      const before = mapPath(at, [{ from: m.to, to: m.from }]);
      if (before) out.push((at = before));
    }
    return out;
  }

  /** アイデア・タスクを先頭にした一覧 */
  async list(): Promise<ProjectListing[]> {
    const [projects, paths] = await Promise.all([this.projects(), this.localPaths()]);
    return [
      { id: INBOX_ID, name: INBOX_NAME, kind: 'inbox', path: this.homePath },
      { id: TASKS_ID, name: TASKS_NAME, kind: 'task', path: this.tasks.worktreePath },
      ...projects.map((p) => ({
        id: p.id,
        name: p.name,
        kind: 'project' as const,
        repoUrl: p.repoUrl,
        summary: p.summary,
        path: paths[p.id] && existsSync(paths[p.id]!) ? paths[p.id] : undefined,
        ...(paths[p.id] && !existsSync(paths[p.id]!) ? { pathMissing: true } : {}),
      })),
    ];
  }

  async get(id: string): Promise<ProjectListing | undefined> {
    return (await this.list()).find((p) => p.id === id);
  }

  /**
   * 手元のフォルダ（git リポジトリ）をプロジェクトとして登録する。
   * 一覧（projects.json）に足すのはまだないときだけ。保存（commit・push）は呼び出し側で行う。
   */
  /**
   * フォルダをプロジェクトとして追加する。同じリポジトリのプロジェクトがあれば、その場所を付け替える。
   * フォルダの名前が変わっていたら、プロジェクトの名前もそれに合わせる（renamed）
   */
  async addFolder(folder: string): Promise<{ listing: ProjectListing; added: boolean; renamed?: boolean }> {
    let root: string;
    try {
      root = path.resolve(await git(folder, ['rev-parse', '--show-toplevel']));
    } catch {
      throw new Error(`git リポジトリではありません: ${folder}。リポジトリでないフォルダは「タスク」の作業フォルダにできます`);
    }
    if (path.resolve(root).toLowerCase() === path.resolve(this.homePath).toLowerCase()) {
      throw new Error('ワークスペース（iolite-home）自体はプロジェクトにできません');
    }
    const repoUrl = await originUrl(root);
    const id = projectIdFor(repoUrl, root);
    const projects = await this.projects();
    let entry = projects.find((p) => p.id === id);
    const added = !entry;
    const name = path.basename(root);
    let renamed = false;
    if (!entry) {
      entry = { id, name, repoUrl, addedAt: new Date().toISOString() };
      await this.#saveProjects([...projects, entry]);
    } else if (entry.name !== name) {
      entry = { ...entry, name };
      renamed = true;
      await this.#saveProjects(projects.map((p) => (p.id === id ? entry! : p)));
    }
    await this.#setLocalPath(id, root);
    return {
      listing: { id, name: entry.name, kind: 'project', repoUrl, summary: entry.summary, path: root },
      added,
      ...(renamed ? { renamed } : {}),
    };
  }
}
