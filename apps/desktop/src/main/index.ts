import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path, { join } from 'node:path';
import {
  checkTools,
  EngineHost,
  findRemoteHome,
  hasLocalHome,
  homePathIn,
  projectsBase,
  taskBase,
  loadOrCreateDevice,
  prepareWorkspace,
  resolveAgyBinary,
  resolveClaudeBinary,
  type FolderInfo,
  TASKS_ID,
  inspectFolder,
} from '@iolite/engine';
import { parseServerUrl } from '@iolite/server/address';
import { createEngineApi, type EngineMethod, optStr, str, toNewProject } from '@iolite/server/api';
import { checkServer, type ConnectionState, RemoteEngine } from '@iolite/server/client';
import type { UploadedAttachment } from '@iolite/server/protocol';
import { engineBridgeHandler, ThreadBridge } from '@iolite/server/thread-bridge';
import { app, BrowserWindow, clipboard, dialog, ipcMain, powerMonitor, safeStorage, screen, shell, type Tray } from 'electron';
import { IPC } from '../shared/ipc.ts';
import { fixShellPath } from './shell-path.ts';
import { Attachments } from './attachments.ts';
import { PREVIEW_TOOLS } from '@iolite/mcp-iolite/preview-protocol';
import { loadServerConfig, saveServerConfig, type ServerConfig } from './server-config.ts';
import { type CloseAction, isCloseAction, loadCloseAction, saveCloseAction } from './close-action.ts';
import { createTray } from './tray.ts';
import { registerVisualScheme, serveVisualFrame } from './visual-protocol.ts';
import { loadWindowState, trackWindowState } from './window-state.ts';
import { ViewStateFile } from './view-state.ts';
import { type LinkInfo, resolveLink } from './links.ts';
import { BrowserPane } from './preview.ts';
import { loadPreviewMuted, savePreviewMuted } from './preview-muted.ts';
import { Updater } from './updater.ts';
import { shellInvoke, Terminals } from './terminals.ts';
import { changeFolder, folderPlan, otherIoliteRunning, type FolderHooks } from './iolite-folder.ts';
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
 * workspacePath：ワークスペース（iolite-home）の場所。既定は「ドキュメント/Iolite/data」
 * baseDir：Iolite のフォルダ（アイデア・タスク・プロジェクトの置き場）。省くと iolite-home の親
 */
const settingsFile = () => path.join(sharedSettingsDir(), 'local-settings.json');
const defaultBase = () => path.join(app.getPath('documents'), 'Iolite');

interface LocalSettings {
  workspacePath?: string;
  baseDir?: string;
}

function localSettings(): LocalSettings {
  try {
    return JSON.parse(readFileSync(settingsFile(), 'utf8')) as LocalSettings;
  } catch {
    // 設定がなければ既定の場所
    return {};
  }
}

const workspacePath = (): string => localSettings().workspacePath || homePathIn(defaultBase());

/** 場所を書き込む。Iolite のフォルダが iolite-home の親なら、baseDir は書かない */
function saveWorkspacePath(home: string, base = path.dirname(home)): void {
  const data: LocalSettings = { ...localSettings(), workspacePath: home, baseDir: base };
  if (base === path.dirname(home)) delete data.baseDir;
  mkdirSync(path.dirname(settingsFile()), { recursive: true });
  writeFileSync(settingsFile(), JSON.stringify(data, null, 2), 'utf8');
}

/** Iolite のフォルダ。新しいプロジェクトやログインのターミナルもここ */
const workBase = (): string => localSettings().baseDir || path.dirname(workspacePath());
const localPathsFile = () => path.join(sharedSettingsDir(), 'project-paths.json');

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
const previewMutedFile = () => join(app.getPath('userData'), 'preview-muted.json');
const preview = new BrowserPane(() => mainWindow, {
  allowedRoots: previewRoots,
  baseDir: () => workBase(),
  show: () => mainWindow?.webContents.send(IPC.previewShow),
  onState: (state) => mainWindow?.webContents.send(IPC.previewEvent, state),
});

/** スレッドどうしのやりとり（MCP の list_threads・read_thread・ask_thread）の通り道 */
const threadBridge = new ThreadBridge(engineBridgeHandler(() => engine()));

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
    workspace: { homePath: home, localPathsFile: localPathsFile(), baseDir: workBase() },
  });
  h.on((event) => mainWindow?.webContents.send(IPC.event, event));
  h.onProject((event) => mainWindow?.webContents.send(IPC.projectEvent, event));
  h.start();
  return h;
}

function engine(): EngineHost {
  if (remote) throw new Error('サーバーモードでは使えません');
  if (!host) throw new Error('エンジンの準備ができていません');
  return host;
}

// ---- サーバーモード（常時起動サーバーのエンジンにつなぐ。既定はオフ） ----

const serverFile = () => join(app.getPath('userData'), 'server.json');
const vault = {
  encrypt: (text: string) => {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('この端末では合言葉を安全に保存できません');
    return safeStorage.encryptString(text).toString('base64');
  },
  decrypt: (data: string) => safeStorage.decryptString(Buffer.from(data, 'base64')),
};
let serverConfig: ServerConfig = { enabled: false, url: '', token: '' };
/** つないでいるサーバー。端末モードなら undefined */
let remote: RemoteEngine | undefined;
let connection: ConnectionState = { state: 'connecting' };

/** 画面に渡す状態（合言葉そのものは渡さない） */
const serverState = () => ({
  enabled: remote !== undefined,
  url: serverConfig.url,
  hasToken: serverConfig.token !== '',
  connection,
});

/** 設定に合わせて、アプリの中のエンジンかサーバーのどちらかを使い始める */
async function startEngine(): Promise<void> {
  if (!serverConfig.enabled) {
    host = await createHost();
    return;
  }
  connection = { state: 'connecting' };
  remote = new RemoteEngine({
    url: serverConfig.url,
    token: serverConfig.token,
    onEvent: (event) => mainWindow?.webContents.send(IPC.event, event),
    onProjectEvent: (event) => mainWindow?.webContents.send(IPC.projectEvent, event),
    onState: (state) => {
      connection = state;
      mainWindow?.webContents.send(IPC.serverEvent, serverState());
    },
    onReset: () => mainWindow?.webContents.send(IPC.serverReset),
  });
  remote.start();
}

/** 使っているエンジンを終える（端末モードなら、保存してロックを手放す） */
async function stopEngine(): Promise<void> {
  remote?.close();
  remote = undefined;
  const old = host;
  host = undefined;
  await old?.shutdown();
}

/** フォルダを移している間だけある */
let relocating: { abort: AbortController; done: Promise<unknown> } | undefined;

const folderHooks: FolderHooks = {
  source: async () => ({ ...(await engine().relocateSource()), appPath: process.execPath }),
  working: () => engine().working,
  otherRunning: otherIoliteRunning,
  stop: async () => {
    terminals.killAll();
    await stopEngine();
  },
  start: startEngine,
  save: (base, home) => saveWorkspacePath(home ?? workspacePath(), base),
  get localPathsFile() {
    return localPathsFile();
  },
  trash: (folder) => shell.trashItem(folder),
  onProgress: (p) => mainWindow?.webContents.send(IPC.folderProgress, p),
};

const terminals = new Terminals({
  onData: (id, data) => mainWindow?.webContents.send(IPC.terminalEvent, { type: 'data', id, data }),
  onExit: (id, exitCode) => mainWindow?.webContents.send(IPC.terminalEvent, { type: 'exit', id, exitCode }),
});

const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

/** Claude Code CLI のログインを始めるコマンド（ログインそのものは CLI が行う） */
function claudeLoginCommand(): string {
  const binary = resolveClaudeBinary();
  if (binary) return shellInvoke(binary, ['auth', 'login']);
  const message = 'Claude Code の CLI が見つかりません。インストールしてから、もう一度お試しください。';
  return process.platform === 'win32' ? `Write-Host '${message}'` : `echo '${message}'`;
}

/** エンジンの操作のうち、画面からそのまま呼べるもの（サーバーモードなら、サーバーに中継する） */
const ENGINE_METHODS = [
  'listProjects', 'listThreads', 'createThread', 'createTask', 'currentBranch', 'switchBranch', 'listBranches', 'setWorkBranch', 'taskFolder',
  'listFolders', 'setThreadFolder', 'renameThread', 'deleteThread', 'archiveThread', 'listArchived', 'setThreadParent',
  'loadHistory', 'respondPermission', 'interrupt', 'cancelQueued', 'sendQueuedNow', 'setRunSettings', 'startImplementation',
  'createProject', 'createProjectFromInbox', 'lockStatus', 'refreshLock', 'takeOver', 'saveNow', 'listChanges', 'fileDiff', 'acceptChange',
  'revertChange', 'rules', 'saveRules', 'answerRule', 'agentStatus', 'agentStatuses', 'agentUsage', 'agyUsage', 'agyModels',
  'agentModels', 'switchAgent', 'cliCheck', 'cliUpdate', 'cloneProject',
] as const satisfies readonly EngineMethod[];

function registerIpc(): void {
  // プロジェクトは画面から ID だけを受け取り、場所はワークスペースの登録から決める
  const project = async (projectId: unknown) => engine().getProject(str(projectId, 'projectId'));

  const api: Record<EngineMethod, (args: readonly unknown[]) => unknown> = createEngineApi(engine);
  /** プロジェクトの置き場所として、作者がフォルダを選ぶ画面で選んだもの（画面から届く場所は、この中のものだけ使う） */
  const pickedFolders = new Set<string>();
  for (const method of ENGINE_METHODS) {
    ipcMain.handle(IPC[method], (_, ...args: unknown[]) => {
      // タスクはどのフォルダでも使えるので、選ぶ画面で選んだものだけを受ける
      if (method === 'setThreadFolder' && args[0] === TASKS_ID && args[2] != null && (remote || !pickedFolders.has(str(args[2], 'folder')))) {
        throw new Error('フォルダを選び直してください');
      }
      if (method === 'createTask') {
        const folder = optStr((args[0] as { folder?: unknown } | null | undefined)?.folder);
        if (folder !== undefined && (remote || !pickedFolders.has(folder))) throw new Error('フォルダを選び直してください');
      }
      if (method === 'createProject' || method === 'createProjectFromInbox') {
        const { place } = toNewProject(args[method === 'createProject' ? 0 : 1]);
        const folder = place.kind === 'existing' ? place.folder : place.kind === 'new' ? place.parentDir : undefined;
        if (folder !== undefined && (remote || !pickedFolders.has(folder))) throw new Error('フォルダを選び直してください');
      }
      return remote ? remote.call(method, args) : api[method](args);
    });
  }
  // existing：プロジェクトにするフォルダ（様子も返す）。parent：新しいフォルダを作る場所。task：タスクの作業フォルダ
  ipcMain.handle(IPC.pickProjectFolder, async (_, purpose: unknown): Promise<FolderInfo | undefined> => {
    const options = {
      title: purpose === 'parent' ? 'フォルダを作る場所を選ぶ' : purpose === 'task' ? '作業フォルダを選ぶ' : 'プロジェクトのフォルダを選ぶ',
      defaultPath: workBase(),
      properties: ['openDirectory' as const, 'createDirectory' as const],
    };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    const folder = result.filePaths[0];
    if (result.canceled || !folder) return undefined;
    const info = purpose === 'parent' || purpose === 'task' ? { path: folder, name: path.basename(folder), isRepo: false, branches: [], dirty: false } : await inspectFolder(folder);
    pickedFolders.add(info.path);
    return info;
  });

  // サーバーモード
  ipcMain.handle(IPC.serverState, () => serverState());
  ipcMain.handle(IPC.serverSave, async (_, options: unknown) => {
    const o = (typeof options === 'object' && options !== null ? options : {}) as Record<string, unknown>;
    const enabled = o['enabled'] === true;
    // 合言葉を入れ直さなければ、前のものを使う
    const token = optStr(o['token'])?.trim() || serverConfig.token;
    const url = optStr(o['url']) ? parseServerUrl(str(o['url'], 'url')) : serverConfig.url;
    if (enabled) {
      if (!url || !token) throw new Error('接続先と合言葉を入れてください');
      // つながることを確かめてから切り替える
      await checkServer(url, token);
    }
    const next = { enabled, url, token };
    saveServerConfig(serverFile(), next, vault);
    await stopEngine();
    serverConfig = next;
    await startEngine();
    mainWindow?.webContents.reload();
  });
  // 会話の全体と途中経過を、知らせとして届けてもらう。端末モードでは使わない（false）
  ipcMain.handle(IPC.openThread, async (_, projectId: unknown, threadId: unknown) => {
    if (!remote) return false;
    await remote.call('openThread', [projectId, threadId]);
    return true;
  });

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
  ipcMain.handle(IPC.loadViewState, () => viewState?.values ?? {});
  ipcMain.on(IPC.setViewState, (_, key: unknown, value: unknown) => viewState?.set(key, value));
  ipcMain.handle(IPC.getCloseAction, () => closeAction);
  ipcMain.handle(IPC.setCloseAction, (_, action: unknown) => {
    if (!isCloseAction(action)) throw new Error('知らない設定です');
    saveCloseAction(closeActionFile(), action);
    closeAction = action;
    updateTray();
  });
  ipcMain.handle(IPC.appInfo, () => ({ name: app.getName(), version: app.getVersion(), dev: isDevBuild }));

  // 初期設定（ウィザード）
  ipcMain.handle(IPC.setupStatus, async () => {
    const tools = await checkTools();
    const login = tools.gh.login;
    return {
      needed: !existsSync(workspacePath()),
      base: path.dirname(workspacePath()),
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
    await stopEngine();
    await startEngine();
    return { home };
  });

  // Iolite のフォルダ
  const needLocal = () => {
    if (remote) throw new Error('サーバーモードでは使えません');
  };
  ipcMain.handle(IPC.folderState, () => ({ base: workBase(), projects: projectsBase(workBase()), tasks: taskBase(workBase()) }));
  ipcMain.handle(IPC.folderPick, async () => {
    needLocal();
    const options = { title: 'Iolite のフォルダを選ぶ', properties: ['openDirectory' as const, 'createDirectory' as const] };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    const base = result.canceled ? undefined : result.filePaths[0];
    if (!base) return undefined;
    pickedFolders.add(base);
    return { base, ...(await folderPlan(folderHooks, base)) };
  });
  ipcMain.handle(IPC.folderApply, async (_, base: unknown, items: unknown) => {
    needLocal();
    const target = str(base, 'base');
    if (!pickedFolders.has(target)) throw new Error('フォルダを選び直してください');
    if (relocating) throw new Error('フォルダを移動しています');
    const ids = Array.isArray(items) ? items.map((i) => str(i, 'item')) : [];
    const abort = new AbortController();
    const run = changeFolder(folderHooks, { base: target, items: ids }, abort.signal);
    relocating = { abort, done: run.catch(() => undefined) };
    try {
      return await run;
    } finally {
      relocating = undefined;
    }
  });
  ipcMain.on(IPC.folderCancel, () => relocating?.abort.abort());
  // 選んだフォルダをプロジェクトに追加する（copy なら、Iolite のフォルダに写して使う）
  ipcMain.handle(IPC.addProjectAt, (_, folder: unknown, copy: unknown) => {
    const target = str(folder, 'folder');
    if (!pickedFolders.has(target)) throw new Error('フォルダを選び直してください');
    return engine().addProjectFolder(target, { copy: copy === true });
  });

  // チャットの中のリンク
  /** リンクを、そのスレッドの作業フォルダを基準に解釈し、ファイルなら有無を確かめる */
  const linkInfo = async (projectId: unknown, threadId: unknown, href: unknown): Promise<LinkInfo> => {
    if (remote) {
      // サーバーの中のファイルと localhost は、この端末からは開けない
      const info = resolveLink(str(href, 'href'), app.getPath('temp'), app.getPath('temp'));
      return info.kind === 'web' ? info : { kind: 'file', href: info.href, exists: false };
    }
    const p = await project(projectId);
    const cwd = await engine().threadCwd(p, optStr(threadId));
    const info = resolveLink(str(href, 'href'), cwd, p.kind === 'inbox' || p.kind === 'task' ? cwd : p.path);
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
      return void (await preview.open(info.url, { reveal: true }));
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
      return void (await preview.open(info.path, { reveal: true }));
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
  ipcMain.handle(IPC.previewOpen, (_, target: unknown) => preview.open(str(target, 'target'), { reveal: true }));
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
  ipcMain.handle(IPC.previewMute, (_, muted: unknown) => {
    const state = preview.setMuted(muted === true);
    savePreviewMuted(previewMutedFile(), muted === true);
    return state;
  });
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
  ipcMain.handle(IPC.claudeImportAddFolder, (_, folder: unknown, copy: unknown) =>
    engine().addClaudeImportFolder(str(folder, 'folder'), { copy: copy === true }),
  );

  ipcMain.handle(IPC.send, async (_, projectId: unknown, threadId: unknown, text: unknown, attachmentIds: unknown) => {
    const ids = Array.isArray(attachmentIds) ? attachmentIds.map((id) => str(id, 'attachmentId')) : [];
    try {
      if (remote) {
        // 添付は中身ごとサーバーに送る
        const files = attachments.take(ids).map(
          (a): UploadedAttachment => ({
            kind: a.kind,
            name: a.name,
            ...(a.mediaType ? { mediaType: a.mediaType } : {}),
            data: readFileSync(a.path).toString('base64'),
          }),
        );
        await remote.call('send', [projectId, threadId, text, files]);
        return;
      }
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
    if (command === 'quit') return app.quit();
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

/** 画面の状態（app の準備ができてから読む） */
let viewState: ViewStateFile | undefined;

/** 閉じるボタンを押したときの動き。Mac は、閉じても Dock に残るのがふつうなので設定を出さない */
const closeActionFile = () => join(app.getPath('userData'), 'close-action.json');
const canUseTray = process.platform !== 'darwin';
let closeAction: CloseAction = 'quit';
let tray: Tray | undefined;

/** 設定に合わせて、通知領域のアイコンを出す・消す */
function updateTray(): void {
  if (closeAction === 'tray') {
    tray ??= createTray({ onOpen: showWindow, onQuit: () => app.quit() });
  } else {
    tray?.destroy();
    tray = undefined;
  }
}

/** ウィンドウを前に出す（なければ作る） */
function showWindow(): void {
  if (quitting) return;
  if (!mainWindow) return createWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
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
  win.on('close', (e) => {
    // 通知領域に残すとき、または終了の保存を待っているときは、閉じずに隠すだけにする
    if (stopped || !(quitting || (closeAction === 'tray' && tray))) return;
    e.preventDefault();
    win.hide();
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

// 同じアプリは1つだけ動かす。もう一度起動したときは、動いているほうのウィンドウを出す
// （--quit を付けて起動すると、通知領域に残っているものも含めて、保存してから終了させる）
const QUIT_ARG = '--quit';
/** 終了の処理中に、もう一度起動された（終わってから開き直す） */
let reopen = false;
// もう動いているか、終了させるための起動なら、何も始めずに終わる（合図は動いているほうの second-instance に届く）
const startHere = app.requestSingleInstanceLock() && !process.argv.includes(QUIT_ARG);
if (!startHere) app.exit();
app.on('second-instance', (_, argv) => {
  if (argv.includes(QUIT_ARG)) app.quit();
  else if (quitting) reopen = true;
  else if (app.isReady()) showWindow();
});

registerVisualScheme();

void app.whenReady().then(async () => {
  if (!startHere) return;
  serveVisualFrame();
  preview.setMuted(loadPreviewMuted(previewMutedFile()));
  // Mac では Finder から起動すると PATH が足りないので、claude・git・gh を見つけられるように補う
  fixShellPath();
  migrateDevProjectPaths();
  applyTheme(loadTheme());
  viewState = new ViewStateFile(join(app.getPath('userData'), 'view-state.json'));
  await preview.listen(runtimeDir).catch((err: unknown) => console.error('ブラウザペインの通り道を開けませんでした', err));
  await threadBridge.listen(runtimeDir).catch((err: unknown) => console.error('スレッドどうしの通り道を開けませんでした', err));
  serverConfig = loadServerConfig(serverFile(), vault);
  await startEngine();
  updater = new Updater((state) => mainWindow?.webContents.send(IPC.updateEvent, state), { disabled: isDevBuild });
  setupAppMenu();
  registerIpc();
  if (canUseTray) closeAction = loadCloseAction(closeActionFile());
  updateTray();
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
/** 保存とロックの手放しが終わった（これより前には終わらせない） */
let stopped = false;
app.on('before-quit', (e) => {
  if (stopped) return;
  e.preventDefault();
  if (quitting) return;
  quitting = true;
  // 保存は裏で続け、ウィンドウは待たせずに消す
  mainWindow?.hide();
  terminals.killAll();
  // フォルダを移している途中なら、中止して片付けてから終わる
  relocating?.abort.abort();
  void (relocating?.done ?? Promise.resolve()).then(stopEngine).finally(() => {
    // 保存とロックの手放しが終わってから、準備できた更新を当てる（押していなければ再起動はしない）
    stopped = true;
    viewState?.flush();
    const updating = updater?.hasStaged ?? false;
    updater?.applyStaged(relaunchAfterUpdate || reopen);
    if (reopen && !updating) app.relaunch();
    tray?.destroy();
    app.quit();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
