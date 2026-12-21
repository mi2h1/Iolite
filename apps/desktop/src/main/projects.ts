/**
 * この端末で開いたプロジェクトの一覧（端末ローカル）。
 * ワークスペース全体の一覧（iolite-home の projects.json）はステップ8で作り、そちらに置き換える。
 */
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { git, type ProjectRef } from '@iolite/engine';

export class LocalProjects {
  readonly #file: string;

  constructor(file: string) {
    this.#file = file;
  }

  async list(): Promise<ProjectRef[]> {
    try {
      const data = JSON.parse(await readFile(this.#file, 'utf8')) as { projects?: ProjectRef[] };
      return Array.isArray(data.projects) ? data.projects : [];
    } catch {
      return [];
    }
  }

  async get(id: string): Promise<ProjectRef> {
    const project = (await this.list()).find((p) => p.id === id);
    if (!project) throw new Error(`プロジェクトが見つかりません: ${id}`);
    return project;
  }

  /** フォルダをプロジェクトとして追加する。git リポジトリのルートに合わせる */
  async add(folder: string): Promise<ProjectRef> {
    let root: string;
    try {
      root = path.resolve(await git(folder, ['rev-parse', '--show-toplevel']));
    } catch {
      throw new Error(`git リポジトリではありません: ${folder}`);
    }
    const id = createHash('sha1').update(root.toLowerCase()).digest('hex').slice(0, 12);
    const projects = await this.list();
    const existing = projects.find((p) => p.id === id);
    if (existing) return existing;
    const project: ProjectRef = { id, name: path.basename(root), path: root };
    await writeFile(this.#file, JSON.stringify({ projects: [...projects, project] }, null, 2), 'utf8');
    return project;
  }
}
