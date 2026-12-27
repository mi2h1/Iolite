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

export class Workspace {
  readonly homePath: string;
  readonly store: StateStore;
  /** タスクの記録の置き場（この端末だけ） */
  readonly tasks: StateStore;
  readonly #localFile: string;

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
    return new Workspace(store.worktreePath, store, tasks, options.localPathsFile);
  }

  async projects(): Promise<WorkspaceProject[]> {
    const data = await this.store.readJson<{ projects?: WorkspaceProject[] }>(PROJECTS_FILE);
    return Array.isArray(data?.projects) ? data.projects : [];
  }

  async #saveProjects(projects: WorkspaceProject[]): Promise<void> {
    await this.store.writeJson(PROJECTS_FILE, { projects });
  }

  async localPaths(): Promise<Record<string, string>> {
    try {
      const data = JSON.parse(await readFile(this.#localFile, 'utf8')) as { paths?: Record<string, string> };
      return data.paths ?? {};
    } catch {
      return {};
    }
  }

  async #setLocalPath(id: string, folder: string): Promise<void> {
    const paths = { ...(await this.localPaths()), [id]: folder };
    await mkdir(path.dirname(this.#localFile), { recursive: true });
    await writeFile(this.#localFile, JSON.stringify({ paths }, null, 2), 'utf8');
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
