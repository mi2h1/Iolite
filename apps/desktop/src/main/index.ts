import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path, { join } from 'node:path';
import {
  checkTools,
  type AgyModelInfo,
  type ClaudeModelInfo,
  EngineHost,
  findRemoteHome,
  hasLocalHome,
  homePathIn,
  loadOrCreateDevice,
  prepareWorkspace,
  fetchClaudeModels,
  isAgentKind,
  PERMISSION_MODES,
  type PermissionDecision,
  resolveAgyBinary,
  resolveClaudeBinary,
} from '@iolite/engine';
import { app, BrowserWindow, clipboard, dialog, ipcMain, powerMonitor, screen, shell } from 'electron';
import { IPC } from '../shared/ipc.ts';
import { fixShellPath } from './shell-path.ts';
import { Attachments } from './attachments.ts';
import { PREVIEW_TOOLS } from '@iolite/mcp-iolite/preview-protocol';
import { ThreadBridge } from './thread-bridge.ts';
import { loadWindowState, trackWindowState } from './window-state.ts';
import { type LinkInfo, resolveLink } from './links.ts';
import { BrowserPane } from './preview.ts';
import { Updater } from './updater.ts';
import { shellInvoke, Terminals } from './terminals.ts';
import { frameOptions, isAppCommand, runAppCommand, setupAppMenu, setupFrame, applyTheme, isTheme, refreshFrame, type Theme } from './window-frame.ts';

let mainWindow: BrowserWindow | undefined;

/** この PC で作った開発版（Iolite Dev）か。リリース版と並べて入れ、設定は別に持つ */
const isDevBuild = app.getName() === 'Iolite Dev';

/**
 * 作業フォルダの場所とプロジェクトのフォルダの記録を置く場所。
 * 開発版もリリース版と同じファイルを使う（どちらでプロジェクトを足しても、もう片方で見える）。
 * 端末の情報（device.json）や画面の状態は、それぞれのアプリの userData に置く
 */
const sharedSettingsDir = () => (isDevBuild ? path.join(app.getPath('appData'), 'Iolite') : app.getPath('userData'));

/** 以前の開発版が自分の userData に書いたプロジェクトのフォルダの記録を、共通のファイルへ移す（一度だけ） */
function migrateDevProjectPaths(): void {
  if (!isDevBuild) return;
  const own = path.join(app.getPath('userData'), 'project-paths.json');
  if (!existsSync(own)) return;
  const shared = path.join(sharedSettingsDir(), 'project-paths.json');
  const read = (file: string): Record<string, string> => {
    try {
      const data = JSON.parse(readFileSync(file, 'utf8')) as { paths?: Record<string, string> };
      return data.paths ?? {};
    } catch {
      return {};
    }
  };
  const paths = { ...read(own), ...(existsSync(shared) ? read(shared) : {}) };
  mkdirSync(path.dirname(shared), { recursive: true });
  writeFileSync(shared, JSON.stringify({ paths }, null, 2), 'utf8');
  renameSync(own, `${own}.migrated`);
}

/**
 * MCP サーバー iolite は、Electron 本体を Node として動かして起動する（PC に Node がなくても動く）。
 * ビルドのときに main と同じ所（out/main/mcp-server.js）に1つの JavaScript としてまとめてある。
 * 配布版では asar の外（app.asar.unpacked）に出してあるので、そちらを指す。
 */
const mcpServerScript = join(__dirname, 'mcp-server.js').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);

/**
 * 端末ローカルの設定（local-settings.json。開発版もリリース版のものを使う）。
 * workspacePath：ワークスペース（iolite-home）の場所。作業フォルダはその親。既定は「ドキュメント/Iolite/iolite-home」
 */
const settingsFile = () => path.join(sharedSettingsDir(), 'local-settings.json');
const defaultBase = () => path.join(app.getPath('documents'), 'Iolite');

function workspacePath(): string {
  try {
    const data = JSON.parse(readFileSync(settingsFile(), 'utf8')) as { workspacePath?: string };
    if (data.workspacePath) return data.workspacePath;
  } catch {
    // 設定がなければ既定の場所
  }
  return homePathIn(defaultBase());
}

function saveWorkspacePath(home: string): void {
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(readFileSync(settingsFile(), 'utf8')) as Record<string, unknown>;
  } catch {
    // 新しく作る
  }
  mkdirSync(path.dirname(settingsFile()), { recursive: true });
  writeFileSync(settingsFile(), JSON.stringify({ ...data, workspacePath: home }, null, 2), 'utf8');
}

/** 作業フォルダ（iolite-home の親）。新しいプロジェクトやログインのターミナルもここ */
const workBase = () => path.dirname(workspacePath());

/** 端末ローカルの一時フォルダ（再開パケット・添付など。セーブデータには入れない） */
const runtimeDir = path.join(app.getPath('temp'), 'iolite-runtime');
/** 送る前の添付 */
const attachments = new Attachments(runtimeDir);

/** ファイルを開いてよいフォルダ：作業フォルダ・プロジェクト（と worktree）・添付などの一時フォルダ */
function previewRoots(): string[] {
  const roots = [workBase(), runtimeDir];
  try {
    const data = JSON.parse(readFileSync(path.join(sharedSettingsDir(), 'project-paths.json'), 'utf8')) as {
      paths?: Record<string, string>;
    };
    for (const p of Object.values(data.paths ?? {})) roots.push(p, `${p}.worktrees`);
  } catch {
    // まだプロジェクトがない
  }
  return roots;
}

/** ブラウザペイン（ウィンドウより先に作り、MCP サーバーとの通り道を開いておく） */
const preview = new BrowserPane(() => mainWindow, {
  allowedRoots: previewRoots,
  baseDir: () => workBase(),
  show: () => mainWindow?.webContents.send(IPC.previewShow),
  onState: (state) => mainWindow?.webContents.send(IPC.previewEvent, state),
});

/** スレッドどうしのやりとり（MCP の list_threads・read_thread・ask_thread）の通り道 */
const threadBridge = new ThreadBridge(async (method, from, params) => {
  const h = engine();
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  if (method === 'listThreads') return h.listAllThreads();
  if (method === 'readThread') {
    return h.readThread(str(params['threadId']), { last: typeof params['last'] === 'number' ? params['last'] : undefined });
  }
  if (method === 'readProjectNotes') return h.readProjectNotes(from, str(params['query']));
  if (method === 'proposeRule') {
    return h.proposeRule(from, {
      scope: params['scope'] === 'common' ? 'common' : 'project',
      rule: str(params['rule']),
      ...(str(params['replaces']) ? { replaces: str(params['replaces']) } : {}),
      ...(str(params['reason']) ? { reason: str(params['reason']) } : {}),
    });
  }
  return h.askThread(from, str(params['threadId']), str(params['question']));
});

/** アプリの更新（app の準備ができてから作る） */
let updater: Updater | undefined;
/** 「再起動して更新」が押された */
let relaunchAfterUpdate = false;

/** エンジンの窓口。端末 ID を読んでから作る（app の準備ができたあと） */
let host: EngineHost | undefined;

async function createHost(): Promise<EngineHost> {
  // 端末 ID は端末ローカルに置く（ロックで「どの端末が使っているか」を見分ける）
  const loaded = await loadOrCreateDevice(path.join(app.getPath('userData'), 'device.json'));
  // 開発版は別の端末として扱う（リリース版と同時に開くと、片方は閲覧のみになる）
  const device = isDevBuild ? { ...loaded, name: `${loaded.name}（Dev）` } : loaded;
  const home = workspacePath();
  const h = new EngineHost({
    mcpServer: { command: process.execPath, args: [mcpServerScript], env: { ELECTRON_RUN_AS_NODE: '1', ...preview.env, ...threadBridge.env } },
    // Claude がブラウザペインを使う道具は、毎回の確認なしで使わせる（開けるのは localhost と作業フォルダの中だけ）
    extraAllowedTools: PREVIEW_TOOLS,
    runtimeDir,
    device,
    // 見つからなくても渡しておく（開くときに「どこを探したか」をエラーに出すため）
    workspace: { homePath: home, localPathsFile: path.join(sharedSettingsDir(), 'project-paths.json') },
  });
  h.on((event) => mainWindow?.webContents.send(IPC.event, event));
  h.onProject((event) => mainWindow?.webContents.send(IPC.projectEvent, event));
  h.start();
  return h;
}

function engine(): EngineHost {
  if (!host) throw new Error('エンジンの準備ができていません');
  return host;
}

const terminals = new Terminals({
  onData: (id, data) => mainWindow?.webContents.send(IPC.terminalEvent, { type: 'data', id, data }),
  onExit: (id, exitCode) => mainWindow?.webContents.send(IPC.terminalEvent, { type: 'exit', id, exitCode }),
});

const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

const str = (v: unknown, name: string): string => {
  if (typeof v !== 'string' || !v) throw new Error(`${name} が正しくありません`);
  return v;
};

/** Claude Code CLI のログインを始めるコマンド（ログインそのものは CLI が行う） */
function claudeLoginCommand(): string {
  const binary = resolveClaudeBinary();
  if (binary) return shellInvoke(binary, ['auth', 'login']);
  const message = 'Claude Code の CLI が見つかりません。インストールしてから、もう一度お試しください。';
  return process.platform === 'win32' ? `Write-Host '${message}'` : `echo '${message}'`;
}

/** 省略できる文字列（スレッド ID など） */
const optStr = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/** 画面から来た許可の答えを確かめ、必要な値だけで作り直す */
function toDecision(v: unknown): PermissionDecision | undefined {
  if (typeof v !== 'object' || v === null) return undefined;
  const d = v as Record<string, unknown>;
  if (d['behavior'] === 'deny' && typeof d['message'] === 'string') return { behavior: 'deny', message: d['message'] };
  if (d['behavior'] !== 'allow') return undefined;
  if (d['mode'] === undefined) return { behavior: 'allow' };
  const mode = PERMISSION_MODES.find((m) => m === d['mode']);
  return mode ? { behavior: 'allow', mode } : undefined;
}

function registerIpc(): void {
  // プロジェクトは画面から ID だけを受け取り、場所はワークスペースの登録から決める
  const project = async (projectId: unknown) => engine().getProject(str(projectId, 'projectId'));

  ipcMain.handle(IPC.listProjects, () => engine().listProjects());

  ipcMain.handle(IPC.addProject, async () => {
    const options = { title: 'プロジェクトのフォルダを選ぶ', properties: ['openDirectory' as const] };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    const folder = result.filePaths[0];
    if (result.canceled || !folder) return undefined;
    return engine().addProjectFolder(folder);
  });

  ipcMain.handle(IPC.getTheme, () => loadTheme());
  ipcMain.handle(IPC.setTheme, (_, theme: unknown) => {
    if (!isTheme(theme)) throw new Error('知らないテーマです');
    writeFileSync(themeFile(), JSON.stringify({ theme }), 'utf8');
    applyTheme(theme);
    if (mainWindow) refreshFrame(mainWindow);
  });
  ipcMain.handle(IPC.appInfo, () => ({ name: app.getName(), version: app.getVersion(), dev: isDevBuild }));

  // 初期設定（ウィザード）
  ipcMain.handle(IPC.setupStatus, async () => {
    const tools = await checkTools();
    const login = tools.gh.login;
    return {
      needed: !existsSync(workspacePath()),
      base: workBase(),
      defaultBase: defaultBase(),
      tools,
      remoteHome: login ? await findRemoteHome(login) : undefined,
    };
  });
  ipcMain.handle(IPC.setupNeeded, () => !existsSync(workspacePath()));
  ipcMain.handle(IPC.setupInspect, (_, base: unknown) => ({ hasHome: hasLocalHome(str(base, 'base')) }));
  ipcMain.handle(IPC.setupPickFolder, async () => {
    const options = { title: '作業フォルダを選ぶ', properties: ['openDirectory' as const, 'createDirectory' as const] };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    return result.canceled ? undefined : result.filePaths[0];
  });
  ipcMain.handle(IPC.setupApply, async (_, options: unknown) => {
    if (typeof options !== 'object' || options === null) throw new Error('設定の値が正しくありません');
    const o = options as Record<string, unknown>;
    const mode = o['mode'];
    if (mode !== 'existing' && mode !== 'clone' && mode !== 'create') throw new Error('設定の値が正しくありません');
    const base = path.resolve(str(o['base'], 'base'));
    const login = mode === 'clone' || o['github'] === true ? (await checkTools()).gh.login : undefined;
    const home = await prepareWorkspace({ base, mode, github: o['github'] === true, login });
    saveWorkspacePath(home);
    // 新しいワークスペースでエンジンを作り直す（開いていたものは保存してロックを手放す）
    const old = host;
    host = undefined;
    await old?.shutdown();
    host = await createHost();
    return { home };
  });

  // チャットの中のリンク
  /** リンクを、そのスレッドの作業フォルダを基準に解釈し、ファイルなら有無を確かめる */
  const linkInfo = async (projectId: unknown, threadId: unknown, href: unknown): Promise<LinkInfo> => {
    const p = await project(projectId);
    const cwd = await engine().threadCwd(p, optStr(threadId));
    const info = resolveLink(str(href, 'href'), cwd, p.kind === 'inbox' ? cwd : p.path);
    if (info.kind === 'file' && info.path) {
      try {
        const st = statSync(info.path);
        return { ...info, exists: true, isDir: st.isDirectory() };
      } catch {
        return { ...info, exists: false };
      }
    }
    return info;
  };
  ipcMain.handle(IPC.linkResolve, (_, projectId: unknown, threadId: unknown, href: unknown) => linkInfo(projectId, threadId, href));
  ipcMain.handle(IPC.linkOpen, async (_, projectId: unknown, threadId: unknown, href: unknown, how: unknown) => {
    const info = await linkInfo(projectId, threadId, href);
    if (info.kind === 'web' && info.url) return void (await shell.openExternal(info.url));
    if (info.kind === 'local' && info.url) {
      if (how === 'external') return void (await shell.openExternal(info.url));
      return void (await preview.open(info.url));
    }
    if (info.kind === 'file' && info.path) {
      if (!info.exists) throw new Error(`ファイルがありません：${info.path}`);
      if (how === 'app') {
        const err = await shell.openPath(info.path);
        if (err) throw new Error(err);
        return;
      }
      // フォルダや、ペインで開けない場所のファイルは、既定のアプリで開く
      if (info.isDir) return void (await shell.openPath(info.path));
      return void (await preview.open(info.path));
    }
    throw new Error(`開けないリンクです：${info.href}`);
  });
  ipcMain.handle(IPC.linkReveal, async (_, projectId: unknown, threadId: unknown, href: unknown) => {
    const info = await linkInfo(projectId, threadId, href);
    if (info.kind !== 'file' || !info.path || !info.exists) throw new Error('ファイルが見つかりません');
    shell.showItemInFolder(info.path);
  });
  ipcMain.on(IPC.clipboardWrite, (_, text: unknown) => {
    if (typeof text === 'string') clipboard.writeText(text);
  });

  // ブラウザペイン
  ipcMain.on(IPC.previewBounds, (_, bounds: unknown) => {
    if (bounds === null) return preview.setBounds(null);
    if (typeof bounds !== 'object') return;
    const b = bounds as Record<string, unknown>;
    const n = (k: string) => (typeof b[k] === 'number' && Number.isFinite(b[k]) ? (b[k] as number) : 0);
    preview.setBounds({ x: n('x'), y: n('y'), width: n('width'), height: n('height') });
  });
  ipcMain.handle(IPC.previewOpen, (_, target: unknown) => preview.open(str(target, 'target')));
  ipcMain.handle(IPC.previewState, () => preview.paneState());
  ipcMain.handle(IPC.previewTab, async (_, action: unknown, tabId: unknown) => {
    if (action === 'new') return preview.newTab();
    if (action === 'select') preview.selectTab(str(tabId, 'tabId'));
    else if (action === 'close') preview.closeTab(str(tabId, 'tabId'));
    return preview.paneState();
  });
  ipcMain.handle(IPC.previewResize, (_, preset: unknown, colorScheme: unknown) =>
    preview.resize({
      ...(preset === 'desktop' || preset === 'tablet' || preset === 'mobile' ? { preset } : {}),
      ...(colorScheme === 'light' || colorScheme === 'dark' || colorScheme === 'auto' ? { colorScheme } : {}),
    }),
  );
  ipcMain.handle(IPC.previewCapture, () => preview.captureDataUrl());
  ipcMain.on(IPC.previewNav, (_, action: unknown) => {
    if (action === 'back') preview.back();
    else if (action === 'forward') preview.forward();
    else if (action === 'reload') preview.reload();
    else if (action === 'devtools') preview.openDevTools();
  });

  // アプリの更新
  ipcMain.handle(IPC.updateState, () => updater?.state ?? { state: 'idle' });
  ipcMain.handle(IPC.updateCheck, () => updater?.check());
  ipcMain.on(IPC.updateInstall, () => {
    if (!updater?.hasStaged) return;
    relaunchAfterUpdate = true;
    app.quit();
  });

  // Claude（デスクトップアプリなど）からの取り込み
  ipcMain.handle(IPC.claudeImportList, () => engine().listClaudeImports());
  ipcMain.handle(
    IPC.claudeImportRun,
    async (_, projectId: unknown, sessionIds: unknown, memory: unknown, orient: unknown) => {
      if (!Array.isArray(sessionIds)) throw new Error('セッションの指定が正しくありません');
      const ids = sessionIds.map((id) => str(id, 'sessionId'));
      return engine().importClaudeSessions(await project(projectId), ids, { memory: memory === true, orient: orient === true });
    },
  );
  ipcMain.handle(IPC.claudeImportAddFolder, (_, folder: unknown) => engine().addClaudeImportFolder(str(folder, 'folder')));

  ipcMain.handle(IPC.listThreads, async (_, projectId: unknown) => engine().listThreads(await project(projectId)));
  ipcMain.handle(IPC.createThread, async (_, projectId: unknown) => engine().createThread(await project(projectId)));
  ipcMain.handle(IPC.currentBranch, async (_, projectId: unknown) => engine().folderHead(await project(projectId)));
  ipcMain.handle(IPC.switchBranch, async (_, projectId: unknown, branch: unknown) =>
    engine().switchBranch(await project(projectId), str(branch, 'branch')),
  );
  ipcMain.handle(IPC.listBranches, async (_, projectId: unknown) => engine().listBranches(await project(projectId)));
  ipcMain.handle(IPC.setWorkBranch, async (_, projectId: unknown, threadId: unknown, branch: unknown, switchFolder: unknown) =>
    engine().setWorkBranch(await project(projectId), str(threadId, 'threadId'), str(branch, 'branch'), {
      switchFolder: switchFolder === true,
    }),
  );
  ipcMain.handle(IPC.listFolders, async (_, projectId: unknown) => engine().listFolders(await project(projectId)));
  ipcMain.handle(IPC.setThreadFolder, async (_, projectId: unknown, threadId: unknown, folder: unknown) =>
    engine().setThreadFolder(
      await project(projectId),
      str(threadId, 'threadId'),
      folder === undefined || folder === null ? undefined : str(folder, 'folder'),
    ),
  );
  ipcMain.handle(IPC.renameThread, async (_, projectId: unknown, threadId: unknown, title: unknown) =>
    engine().renameThread(await project(projectId), str(threadId, 'threadId'), str(title, 'title')),
  );
  ipcMain.handle(IPC.deleteThread, async (_, projectId: unknown, threadId: unknown) =>
    engine().deleteThread(await project(projectId), str(threadId, 'threadId')),
  );
  ipcMain.handle(IPC.archiveThread, async (_, projectId: unknown, threadId: unknown, archived: unknown) =>
    engine().archiveThread(await project(projectId), str(threadId, 'threadId'), archived === true),
  );
  ipcMain.handle(IPC.listArchived, () => engine().listArchivedThreads());
  ipcMain.handle(IPC.setThreadParent, async (_, projectId: unknown, threadId: unknown, parentId: unknown) =>
    engine().setThreadParent(
      await project(projectId),
      str(threadId, 'threadId'),
      parentId === null || parentId === undefined ? undefined : str(parentId, 'parentId'),
    ),
  );
  ipcMain.handle(IPC.loadHistory, async (_, projectId: unknown, threadId: unknown) =>
    engine().loadHistory(await project(projectId), str(threadId, 'threadId')),
  );
  ipcMain.handle(IPC.send, async (_, projectId: unknown, threadId: unknown, text: unknown, attachmentIds: unknown) => {
    const ids = Array.isArray(attachmentIds) ? attachmentIds.map((id) => str(id, 'attachmentId')) : [];
    try {
      await engine().send(await project(projectId), str(threadId, 'threadId'), str(text, 'text'), attachments.take(ids));
    } finally {
      // エンジンが置き場へ写したので、用意したものは消す
      await attachments.discard(ids);
    }
  });

  // 添付：ファイルを選ぶ・場所から・中身から（貼り付け）・取り消し
  ipcMain.handle(IPC.attachPick, async () => {
    const options = { title: '添付するファイルを選ぶ', properties: ['openFile' as const, 'multiSelections' as const] };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    if (result.canceled) return [];
    return Promise.all(result.filePaths.map((p) => attachments.fromPath(p)));
  });
  ipcMain.handle(IPC.attachPath, (_, filePath: unknown) => attachments.fromPath(str(filePath, 'path')));
  ipcMain.handle(IPC.attachBytes, (_, name: unknown, mime: unknown, bytes: unknown) => {
    if (!(bytes instanceof Uint8Array)) throw new Error('添付の中身が正しくありません');
    return attachments.fromBytes(str(name, 'name'), str(mime, 'mime'), bytes);
  });
  ipcMain.handle(IPC.attachDiscard, (_, id: unknown) => attachments.discard([str(id, 'attachmentId')]));
  ipcMain.handle(IPC.respondPermission, (_, threadId: unknown, requestId: unknown, decision: unknown) => {
    const answer = toDecision(decision);
    if (!answer) throw new Error('許可の答えが正しくありません');
    engine().respondPermission(str(threadId, 'threadId'), str(requestId, 'requestId'), answer);
  });
  ipcMain.handle(IPC.interrupt, (_, threadId: unknown) => engine().interrupt(str(threadId, 'threadId')));
  ipcMain.handle(IPC.cancelQueued, (_, threadId: unknown, id: unknown) =>
    engine().cancelQueued(str(threadId, 'threadId'), str(id, 'id')),
  );
  ipcMain.handle(IPC.setRunSettings, async (_, projectId: unknown, threadId: unknown, patch: unknown) => {
    if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) throw new Error('設定の値が正しくありません');
    // 中身はエンジンで確かめる（知らない値は捨てる）
    return engine().setRunSettings(await project(projectId), str(threadId, 'threadId'), patch as Record<string, never>);
  });

  // 作業場所
  ipcMain.handle(IPC.startImplementation, async (_, projectId: unknown, threadId: unknown) =>
    engine().startImplementation(await project(projectId), str(threadId, 'threadId')),
  );
  ipcMain.handle(IPC.createProjectFromInbox, async (_, threadId: unknown, options: unknown) => {
    const o = (typeof options === 'object' && options !== null ? options : {}) as Record<string, unknown>;
    return engine().createProjectFromInbox(str(threadId, 'threadId'), { name: str(o['name'], 'name'), github: o['github'] === true });
  });

  // ロックと同期
  ipcMain.handle(IPC.lockStatus, async (_, projectId: unknown) => engine().lockStatus(await project(projectId)));
  ipcMain.handle(IPC.refreshLock, async (_, projectId: unknown) => engine().refreshLock(await project(projectId)));
  ipcMain.handle(IPC.takeOver, async (_, projectId: unknown) => engine().takeOver(await project(projectId)));
  ipcMain.handle(IPC.saveNow, async (_, projectId: unknown) =>
    engine().saveProject(await project(projectId), 'Iolite：手動で保存'),
  );

  // 差分パネル（スレッドの作業場所で見る）
  ipcMain.handle(IPC.listChanges, async (_, projectId: unknown, threadId: unknown) =>
    engine().listChanges(await project(projectId), optStr(threadId)),
  );
  ipcMain.handle(IPC.fileDiff, async (_, projectId: unknown, file: unknown, threadId: unknown) =>
    engine().fileDiff(await project(projectId), str(file, 'path'), optStr(threadId)),
  );
  ipcMain.handle(IPC.acceptChange, async (_, projectId: unknown, file: unknown, threadId: unknown) =>
    engine().acceptChange(await project(projectId), str(file, 'path'), optStr(threadId)),
  );
  ipcMain.handle(IPC.revertChange, async (_, projectId: unknown, file: unknown, threadId: unknown) =>
    engine().revertChange(await project(projectId), str(file, 'path'), optStr(threadId)),
  );

  // ターミナル。開く場所は画面からは受け取らず、プロジェクトとスレッドの登録から決める
  ipcMain.handle(
    IPC.terminalCreate,
    async (_, projectId: unknown, cols: unknown, rows: unknown, threadId: unknown, run: unknown) => {
      // プロジェクトを指定しないとき（初期設定のログインなど）は作業フォルダで開く
      let at: string;
      if (projectId === '') {
        const base = workBase();
        mkdirSync(base, { recursive: true });
        at = base;
      } else {
        const cwd = await engine().threadCwd(await project(projectId), optStr(threadId));
        at = existsSync(cwd) ? cwd : app.getPath('home');
      }
      // 決まった手順だけを受ける（画面から任意のコマンドは受け取らない）
      if (run === 'claude-login') {
        return terminals.create(at, num(cols, 80), num(rows, 24), claudeLoginCommand(), 'Claude Code ログイン');
      }
      if (run === 'agy-login') {
        const agy = resolveAgyBinary();
        if (!agy) throw new Error('Antigravity CLI（agy）が見つかりません。先にインストールしてください');
        return terminals.create(at, num(cols, 80), num(rows, 24), shellInvoke(agy, ['login']), 'Antigravity ログイン');
      }
      if (run === 'gh-login') {
        return terminals.create(at, num(cols, 80), num(rows, 24), shellInvoke('gh', ['auth', 'login']), 'GitHub ログイン');
      }
      return terminals.create(at, num(cols, 80), num(rows, 24));
    },
  );

  // 決まり（共通ルール・プロジェクトの決まりごと）
  ipcMain.handle(IPC.rules, async (_, projectId: unknown) => engine().rules(await project(projectId)));
  ipcMain.handle(IPC.saveRules, async (_, projectId: unknown, scope: unknown, text: unknown) => {
    if (scope !== 'common' && scope !== 'project') throw new Error('知らない種類の決まりです');
    if (typeof text !== 'string') throw new Error('決まりの文がありません');
    await engine().saveRules(await project(projectId), scope, text);
  });
  ipcMain.handle(IPC.answerRule, async (_, projectId: unknown, id: unknown, accept: unknown, rule: unknown) => {
    await engine().answerRuleProposal(await project(projectId), str(id, 'id'), accept === true, typeof rule === 'string' ? rule : undefined);
  });

  // エージェントのログイン状態
  ipcMain.handle(IPC.agentStatus, () => engine().agentStatus());
  ipcMain.handle(IPC.agentStatuses, () => engine().agentStatuses());
  // agy の利用上限とモデル（メッセージを送らずに agy のコマンドで取る。裏で定期的には取らない）
  ipcMain.handle(IPC.agyUsage, () => engine().agyUsage());
  let agyModelsCache: { at: number; models: AgyModelInfo[] } | undefined;
  ipcMain.handle(IPC.agyModels, async () => {
    if (agyModelsCache && Date.now() - agyModelsCache.at < 30 * 60_000) return agyModelsCache.models;
    const models = await engine().agyModels();
    if (models.length > 0) agyModelsCache = { at: Date.now(), models };
    return models;
  });
  ipcMain.handle(IPC.switchAgent, async (_, projectId: unknown, threadId: unknown, agent: unknown) => {
    if (!isAgentKind(agent)) throw new Error('知らないエージェントです');
    return engine().switchAgent(await project(projectId), str(threadId, 'threadId'), agent);
  });
  // 利用上限（メッセージを送らずに get_usage で取る。動いているセッションがあればそこに問い合わせる）
  ipcMain.handle(IPC.agentUsage, () => engine().usage());
  // モデルの一覧（CLI の初期化の返事から。CLI が更新されれば変わるので、30 分たったら取り直す）
  let modelsCache: { at: number; models: ClaudeModelInfo[] } | undefined;
  ipcMain.handle(IPC.agentModels, async () => {
    if (modelsCache && Date.now() - modelsCache.at < 30 * 60_000) return modelsCache.models;
    const models = await fetchClaudeModels();
    if (models.length > 0) modelsCache = { at: Date.now(), models };
    return models;
  });
  // Claude Code CLI の新しい版の確認と更新（更新したら、モデルの一覧も取り直せるようにする）
  ipcMain.handle(IPC.cliCheck, () => engine().checkCli());
  ipcMain.handle(IPC.cliUpdate, async () => {
    const result = await engine().updateCli();
    modelsCache = undefined;
    return result;
  });
  ipcMain.on(IPC.terminalWrite, (_, id: unknown, data: unknown) => {
    if (typeof id === 'string' && typeof data === 'string') terminals.write(id, data);
  });
  ipcMain.on(IPC.terminalResize, (_, id: unknown, cols: unknown, rows: unknown) => {
    if (typeof id === 'string') terminals.resize(id, num(cols, 0), num(rows, 0));
  });
  ipcMain.on(IPC.terminalKill, (_, id: unknown) => {
    if (typeof id === 'string') terminals.kill(id);
  });

  // 上の帯のメニューからの操作（決まった操作だけを受ける）
  ipcMain.on(IPC.appCommand, (e, command: unknown) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (win && isAppCommand(command)) runAppCommand(win, command);
  });
}
/** 画面のテーマ（端末ローカル。userData の theme.json） */
const themeFile = () => join(app.getPath('userData'), 'theme.json');
function loadTheme(): Theme {
  try {
    const v = (JSON.parse(readFileSync(themeFile(), 'utf8')) as { theme?: unknown }).theme;
    return isTheme(v) ? v : 'system';
  } catch {
    return 'system';
  }
}

function createWindow(): void {
  // 前に閉じたときの大きさ・位置で開く
  const stateFile = join(app.getPath('userData'), 'window-state.json');
  const saved = loadWindowState(
    stateFile,
    screen.getAllDisplays().map((d) => d.workArea),
    { width: 760, height: 480 },
  );
  const win = new BrowserWindow({
    width: saved.width,
    height: saved.height,
    ...(saved.x !== undefined && saved.y !== undefined ? { x: saved.x, y: saved.y } : {}),
    minWidth: 760,
    minHeight: 480,
    show: false,
    title: app.getName(),
    // 開発中もタスクバーにアイコンを出す（配布版は実行ファイルのアイコンを使う）
    ...(!app.isPackaged && process.platform !== 'darwin'
      ? { icon: join(app.getAppPath(), 'build', process.platform === 'win32' ? 'icon-win.png' : 'icon.png') }
      : {}),
    ...frameOptions(),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  mainWindow = win;
  setupFrame(win);
  trackWindowState(win, stateFile);
  win.once('ready-to-show', () => {
    if (saved.maximized) win.maximize();
    win.show();
  });
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = undefined;
    terminals.killAll();
    preview.reset();
  });

  // 画面内のリンクから新しいウィンドウは開かせない。https だけ既定のブラウザで開く
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  // 画面そのものが別のページに移らないようにする
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win.webContents.getURL()) e.preventDefault();
  });

  const devUrl = process.env['ELECTRON_RENDERER_URL'];
  if (!app.isPackaged && devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'));
  }
}

void app.whenReady().then(async () => {
  // Mac では Finder から起動すると PATH が足りないので、claude・git・gh を見つけられるように補う
  fixShellPath();
  migrateDevProjectPaths();
  applyTheme(loadTheme());
  await preview.listen(runtimeDir).catch((err: unknown) => console.error('ブラウザペインの通り道を開けませんでした', err));
  await threadBridge.listen(runtimeDir).catch((err: unknown) => console.error('スレッドどうしの通り道を開けませんでした', err));
  host = await createHost();
  updater = new Updater((state) => mainWindow?.webContents.send(IPC.updateEvent, state), { disabled: isDevBuild });
  setupAppMenu();
  registerIpc();
  createWindow();
  updater.start();

  // スリープの前に保存してロックを手放し、戻ったら取り直す
  powerMonitor.on('suspend', () => void host?.suspend());
  powerMonitor.on('resume', () => void host?.resume());

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// 終了するときは、セッションを閉じ、保存してロックを手放してから終わる
let quitting = false;
app.on('before-quit', (e) => {
  if (quitting) return;
  e.preventDefault();
  quitting = true;
  terminals.killAll();
  void (host?.shutdown() ?? Promise.resolve()).finally(() => {
    // 保存とロックの手放しが終わってから、準備できた更新を当てる（押していなければ再起動はしない）
    updater?.applyStaged(relaunchAfterUpdate);
    app.quit();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
