/**
 * 画面からエンジンへの求めの一覧。アプリの中のエンジンでも、サーバーのエンジンでも同じものを使う。
 * 値は画面や通信から来るので、ここで形を確かめてからエンジンに渡す。
 */
import {
  type AgyModelInfo,
  type ClaudeModelInfo,
  type EngineHost,
  fetchClaudeModels,
  isAgentKind,
  type NewProjectOptions,
  PERMISSION_MODES,
  type PermissionDecision,
} from '@iolite/engine';

/** 必ず要る文字列 */
export const str = (v: unknown, name: string): string => {
  if (typeof v !== 'string' || !v) throw new Error(`${name} が正しくありません`);
  return v;
};
/** 省略できる文字列（スレッド ID など） */
export const optStr = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/** 許可の答えを確かめ、必要な値だけで作り直す */
export function toDecision(v: unknown): PermissionDecision | undefined {
  if (typeof v !== 'object' || v === null) return undefined;
  const d = v as Record<string, unknown>;
  if (d['behavior'] === 'deny' && typeof d['message'] === 'string') return { behavior: 'deny', message: d['message'] };
  if (d['behavior'] !== 'allow') return undefined;
  if (d['answers'] !== undefined && d['answers'] !== null) {
    if (typeof d['answers'] !== 'object') return undefined;
    const entries = Object.entries(d['answers']);
    if (!entries.every((e): e is [string, string] => typeof e[1] === 'string')) return undefined;
    return { behavior: 'allow', answers: Object.fromEntries(entries) };
  }
  if (d['mode'] === undefined || d['mode'] === null) return { behavior: 'allow' };
  const mode = PERMISSION_MODES.find((m) => m === d['mode']);
  return mode ? { behavior: 'allow', mode } : undefined;
}

/** アイデアをプロジェクトにするときの指定を確かめ、必要な値だけで作り直す */
export function toNewProject(v: unknown): NewProjectOptions {
  const obj = (x: unknown) => (typeof x === 'object' && x !== null ? x : {}) as Record<string, unknown>;
  const o = obj(v);
  const p = obj(o['place']);
  const parentDir = optStr(p['parentDir']);
  return {
    place:
      p['kind'] === 'existing'
        ? { kind: 'existing', folder: str(p['folder'], 'folder') }
        : p['kind'] === 'task'
          ? { kind: 'task' }
          : { kind: 'new', name: str(p['name'], 'name'), ...(parentDir ? { parentDir } : {}) },
    branch: str(o['branch'], 'branch'),
    github: o['github'] === true,
    ...(optStr(o['repoName']) ? { repoName: optStr(o['repoName'])! } : {}),
  };
}

type Args = readonly unknown[];

/** 画面から呼べるエンジンの操作（発言の送信・添付・ターミナルなど、場所で扱いの違うものは含めない） */
export function createEngineApi(engine: () => EngineHost) {
  // プロジェクトは ID だけを受け取り、場所はワークスペースの登録から決める
  const project = (id: unknown) => engine().getProject(str(id, 'projectId'));
  const CACHE_MS = 30 * 60_000;
  let agyModels: { at: number; models: AgyModelInfo[] } | undefined;
  let claudeModels: { at: number; models: ClaudeModelInfo[] } | undefined;

  return {
    listProjects: () => engine().listProjects(),
    cloneProject: ([url]: Args) => engine().cloneProject(str(url, 'url')),
    listThreads: async ([p]: Args) => engine().listThreads(await project(p)),
    createThread: async ([p]: Args) => engine().createThread(await project(p)),
    createTask: ([options]: Args) => {
      const o = (typeof options === 'object' && options !== null ? options : {}) as Record<string, unknown>;
      const folder = optStr(o['folder']);
      return engine().createTask({ name: str(o['name'], 'name'), ...(folder ? { folder } : {}) });
    },
    currentBranch: async ([p]: Args) => engine().folderHead(await project(p)),
    switchBranch: async ([p, branch]: Args) => engine().switchBranch(await project(p), str(branch, 'branch')),
    listBranches: async ([p, t]: Args) => engine().listBranches(await project(p), optStr(t)),
    taskFolder: ([t]: Args) => engine().taskFolder(str(t, 'threadId')),
    setWorkBranch: async ([p, t, branch, switchFolder]: Args) =>
      engine().setWorkBranch(await project(p), str(t, 'threadId'), str(branch, 'branch'), { switchFolder: switchFolder === true }),
    listFolders: async ([p]: Args) => engine().listFolders(await project(p)),
    setThreadFolder: async ([p, t, folder]: Args) =>
      engine().setThreadFolder(await project(p), str(t, 'threadId'), folder == null ? undefined : str(folder, 'folder')),
    renameThread: async ([p, t, title]: Args) => engine().renameThread(await project(p), str(t, 'threadId'), str(title, 'title')),
    deleteThread: async ([p, t]: Args) => engine().deleteThread(await project(p), str(t, 'threadId')),
    archiveThread: async ([p, t, archived]: Args) => engine().archiveThread(await project(p), str(t, 'threadId'), archived === true),
    listArchived: () => engine().listArchivedThreads(),
    setThreadParent: async ([p, t, parent]: Args) =>
      engine().setThreadParent(await project(p), str(t, 'threadId'), parent == null ? undefined : str(parent, 'parentId')),
    loadHistory: async ([p, t]: Args) => engine().loadHistory(await project(p), str(t, 'threadId')),
    respondPermission: ([t, requestId, decision]: Args) => {
      const answer = toDecision(decision);
      if (!answer) throw new Error('許可の答えが正しくありません');
      engine().respondPermission(str(t, 'threadId'), str(requestId, 'requestId'), answer);
    },
    interrupt: ([t]: Args) => engine().interrupt(str(t, 'threadId')),
    sendQueuedNow: ([t]: Args) => engine().sendQueuedNow(str(t, 'threadId')),
    cancelQueued: ([t, id]: Args) => engine().cancelQueued(str(t, 'threadId'), str(id, 'id')),
    setRunSettings: async ([p, t, patch]: Args) => {
      if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) throw new Error('設定の値が正しくありません');
      // 中身はエンジンで確かめる（知らない値は捨てる）
      return engine().setRunSettings(await project(p), str(t, 'threadId'), patch as Record<string, never>);
    },
    startImplementation: async ([p, t]: Args) => engine().startImplementation(await project(p), str(t, 'threadId')),
    createProjectFromInbox: ([t, options]: Args) => {
      return engine().createProjectFromInbox(str(t, 'threadId'), toNewProject(options));
    },
    createProject: ([options]: Args) => {
      return engine().createProject(toNewProject(options));
    },
    lockStatus: async ([p]: Args) => engine().lockStatus(await project(p)),
    refreshLock: async ([p]: Args) => engine().refreshLock(await project(p)),
    takeOver: async ([p]: Args) => engine().takeOver(await project(p)),
    saveNow: async ([p]: Args) => engine().saveProject(await project(p), 'Iolite：手動で保存'),
    listChanges: async ([p, t]: Args) => engine().listChanges(await project(p), optStr(t)),
    fileDiff: async ([p, file, t]: Args) => engine().fileDiff(await project(p), str(file, 'path'), optStr(t)),
    acceptChange: async ([p, file, t]: Args) => engine().acceptChange(await project(p), str(file, 'path'), optStr(t)),
    revertChange: async ([p, file, t]: Args) => engine().revertChange(await project(p), str(file, 'path'), optStr(t)),
    rules: async ([p]: Args) => engine().rules(await project(p)),
    saveRules: async ([p, scope, text]: Args) => {
      if (scope !== 'common' && scope !== 'project') throw new Error('知らない種類の決まりです');
      if (typeof text !== 'string') throw new Error('決まりの文がありません');
      await engine().saveRules(await project(p), scope, text);
    },
    answerRule: async ([p, id, accept, rule]: Args) =>
      engine().answerRuleProposal(await project(p), str(id, 'id'), accept === true, typeof rule === 'string' ? rule : undefined),
    agentStatus: () => engine().agentStatus(),
    agentStatuses: () => engine().agentStatuses(),
    // 利用上限（メッセージを送らずに取る。動いているセッションがあればそこに問い合わせる）
    agentUsage: () => engine().usage(),
    // agy の利用上限とモデル（agy のコマンドで取る。裏で定期的には取らない）
    agyUsage: () => engine().agyUsage(),
    agyModels: async () => {
      if (agyModels && Date.now() - agyModels.at < CACHE_MS) return agyModels.models;
      const models = await engine().agyModels();
      if (models.length > 0) agyModels = { at: Date.now(), models };
      return models;
    },
    // モデルの一覧（CLI の初期化の返事から。CLI が更新されれば変わるので、30 分たったら取り直す）
    agentModels: async () => {
      if (claudeModels && Date.now() - claudeModels.at < CACHE_MS) return claudeModels.models;
      const models = await fetchClaudeModels();
      if (models.length > 0) claudeModels = { at: Date.now(), models };
      return models;
    },
    switchAgent: async ([p, t, agent]: Args) => {
      if (!isAgentKind(agent)) throw new Error('知らないエージェントです');
      return engine().switchAgent(await project(p), str(t, 'threadId'), agent);
    },
    cliCheck: () => engine().checkCli(),
    // 更新したら、モデルの一覧も取り直せるようにする
    cliUpdate: async () => {
      const result = await engine().updateCli();
      claudeModels = undefined;
      return result;
    },
  } satisfies Record<string, (args: Args) => unknown>;
}

export type EngineApi = ReturnType<typeof createEngineApi>;
export type EngineMethod = keyof EngineApi;

/** 成功したら、ほかの端末のスレッドの一覧を読み直させる操作（最初の引数がプロジェクト） */
export const CHANGES_THREADS: ReadonlySet<string> = new Set<EngineMethod>([
  'createThread',
  'setWorkBranch',
  'setThreadFolder',
  'renameThread',
  'deleteThread',
  'archiveThread',
  'setThreadParent',
  'startImplementation',
  'switchAgent',
]);
/** 成功したら、プロジェクトの一覧を読み直させる操作 */
export const CHANGES_PROJECTS: ReadonlySet<string> = new Set<EngineMethod>(['cloneProject', 'createProject', 'createProjectFromInbox']);
