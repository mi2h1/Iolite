import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { type ContextUsage, normalizeRunSettings, type RunSettings, type AgentKind, isAgentKind, runFor } from '../agents/types.ts';
import type { StateStore } from '../store/state-store.ts';
import { type LogEntry, parseLog } from './log.ts';
import { parsePlan, type Plan } from './plan.ts';
import { parseProposals, type RuleProposal } from './rules.ts';
import { parseSummary, renderSummary, type Summary } from './summary.ts';

/** meta.json：スレッドの見出しと関係 */
export interface ThreadMeta {
  id: string;
  title: string;
  status: 'active' | 'closed';
  createdAt: string;
  /** 子スレッドなら親の ID */
  parentId?: string;
  /** 作業場所（worktree のブランチ）。相談だけのスレッドにはない */
  branch?: string;
  /** 関連スレッド（他プロジェクトのものは「プロジェクト名/スレッドID」） */
  related: string[];
  /** Claude（デスクトップアプリなど）のセッションから取り込んだなら、その ID */
  importedFrom?: string;
  /**
   * プロジェクトのフォルダで作業するスレッド（branch がない）の作業ブランチ。
   * 最後の返答が終わったときのフォルダのブランチ（取り込んだものは、元のセッションの最後のブランチ）
   */
  workBranch?: string;
  /** マージ済みのため作業ブランチを移したお知らせ（次の送信で消す） */
  branchMoved?: { from: string; to: string };
  /**
   * プロジェクトのフォルダの代わりに作業するフォルダ（同じリポジトリの別の worktree）。
   * この端末にないフォルダなら、プロジェクトのフォルダで作業する
   */
  folder?: string;
}

/** state.json：エンジンが機械的に管理する状態 */
export interface ThreadState {
  /** 担当するエージェント */
  agent: AgentKind;
  /** これまでの往復の数 */
  turns: number;
  /** 要約を最後に更新したときの往復の数 */
  summaryTurn: number;
  /** 直近のコンテキスト使用量 */
  lastContext?: ContextUsage;
  /** 権限のモード・モデル・思考の量（なければ既定） */
  run?: RunSettings;
  /** 取り込んだスレッドの最初のセッションで、続きから開く Claude のセッション（1回使ったら消す） */
  importSessionId?: string;
  updatedAt: string;
}

const now = () => new Date().toISOString();

/** スレッドのフォルダに置くファイル */
const THREAD_FILES = ['meta.json', 'state.json', 'log.jsonl', 'summary.md', 'plan.json'] as const;

/** スレッドの ID：日付＋ランダム（端末をまたいでもぶつからない） */
export function newThreadId(date = new Date()): string {
  const ymd = date.toISOString().slice(0, 10).replace(/-/g, '');
  return `t-${ymd}-${randomBytes(4).toString('hex')}`;
}

/** セーブデータの中のスレッド（`.iolite/threads/<id>/`）を読み書きする */
export class ThreadStore {
  readonly store: StateStore;
  /** データのフォルダの中でスレッドを置く場所の前置き（アイデアなら 'inbox/'） */
  readonly prefix: string;

  constructor(store: StateStore, options: { prefix?: string } = {}) {
    this.store = store;
    this.prefix = options.prefix ?? '';
  }

  /** スレッドのフォルダの絶対パス（MCP サーバーに渡す） */
  threadDir(id: string): string {
    return path.join(this.store.dataRoot, this.prefix, 'threads', id);
  }

  #file(id: string, name: string) {
    return `${this.prefix}threads/${id}/${name}`;
  }

  async create(input: {
    title: string;
    parentId?: string;
    importedFrom?: string;
    workBranch?: string;
    agent?: AgentKind;
  }): Promise<ThreadMeta> {
    const meta: ThreadMeta = {
      id: newThreadId(),
      title: input.title,
      status: 'active',
      createdAt: now(),
      parentId: input.parentId,
      related: [],
      ...(input.importedFrom ? { importedFrom: input.importedFrom } : {}),
      ...(input.workBranch ? { workBranch: input.workBranch } : {}),
    };
    await this.saveMeta(meta);
    await this.saveState(meta.id, { agent: input.agent ?? 'claude-code', turns: 0, summaryTurn: 0, updatedAt: now() });
    return meta;
  }

  async list(): Promise<ThreadMeta[]> {
    const ids = await this.store.list(`${this.prefix}threads`);
    const metas = await Promise.all(ids.map((id) => this.meta(id)));
    return metas.filter((m): m is ThreadMeta => m !== undefined);
  }

  meta(id: string): Promise<ThreadMeta | undefined> {
    return this.store.readJson<ThreadMeta>(this.#file(id, 'meta.json'));
  }

  async saveMeta(meta: ThreadMeta): Promise<void> {
    await this.store.writeJson(this.#file(meta.id, 'meta.json'), meta);
  }

  async state(id: string): Promise<ThreadState> {
    const state = (await this.store.readJson<ThreadState>(this.#file(id, 'state.json'))) ?? {
      agent: 'claude-code',
      turns: 0,
      summaryTurn: 0,
      updatedAt: now(),
    };
    const agent = isAgentKind(state.agent) ? state.agent : 'claude-code';
    return { ...state, agent, run: runFor(agent, normalizeRunSettings(state.run)) };
  }

  async saveState(id: string, state: ThreadState): Promise<void> {
    await this.store.writeJson(this.#file(id, 'state.json'), { ...state, updatedAt: now() });
  }

  async appendLog(id: string, entry: LogEntry): Promise<void> {
    await this.store.appendJsonl(this.#file(id, 'log.jsonl'), entry);
  }

  async readLog(id: string): Promise<LogEntry[]> {
    return parseLog((await this.store.read(this.#file(id, 'log.jsonl'))) ?? '');
  }

  /** やることリストを書く（エージェントを切り替えて引き継ぐときなど。ふだんは MCP の update_plan が書く） */
  async savePlan(id: string, plan: Plan): Promise<void> {
    await this.store.writeJson(this.#file(id, 'plan.json'), plan);
  }

  /** やることリスト（update_plan で立てたもの） */
  async plan(id: string): Promise<Plan | undefined> {
    return parsePlan(await this.store.readJson<unknown>(this.#file(id, 'plan.json')));
  }

  async summary(id: string): Promise<Summary | undefined> {
    const text = await this.store.read(this.#file(id, 'summary.md'));
    return text === undefined ? undefined : parseSummary(text);
  }

  async saveSummary(id: string, summary: Summary): Promise<void> {
    await this.store.write(this.#file(id, 'summary.md'), renderSummary(summary));
  }

  /** スレッドのファイルを、別の場所（アイデア → プロジェクトなど）にそのまま写す */
  async copyTo(target: ThreadStore, id: string): Promise<void> {
    for (const name of THREAD_FILES) {
      const text = await this.store.read(this.#file(id, name));
      if (text !== undefined) await target.store.write(target.#file(id, name), text);
    }
  }

  /** スレッドを消す（移したあとのアイデアなど） */
  async remove(id: string): Promise<void> {
    await this.store.remove(`${this.prefix}threads/${id}`);
  }

  /** 作者が決めたルール（rules.md）。プロジェクトならその決まりごと、アイデア（iolite-home）なら共通ルール */
  rules(): Promise<string | undefined> {
    return this.store.read('rules.md');
  }

  async saveRules(text: string): Promise<void> {
    await this.store.write('rules.md', text.trim() ? `${text.trim()}\n` : '');
  }

  /** 作者の OK を待っている、決まりの提案 */
  async ruleProposals(): Promise<RuleProposal[]> {
    return parseProposals(await this.store.readJson<unknown>(`${this.prefix}rule-proposals.json`));
  }

  async saveRuleProposals(proposals: readonly RuleProposal[]): Promise<void> {
    await this.store.writeJson(`${this.prefix}rule-proposals.json`, proposals);
  }

  /** 資料（project.md。取り込んだメモリーなど） */
  projectNotes(): Promise<string | undefined> {
    return this.store.read('project.md');
  }

  async saveProjectNotes(text: string): Promise<void> {
    await this.store.write('project.md', text);
  }
}
