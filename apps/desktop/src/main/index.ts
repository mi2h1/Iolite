import path, { join } from 'node:path';
import { EngineHost, loadOrCreateDevice, type PermissionDecision } from '@iolite/engine';
import { app, BrowserWindow, dialog, ipcMain, powerMonitor, shell } from 'electron';
import { IPC } from '../shared/ipc.ts';
import { LocalProjects } from './projects.ts';
import { Terminals } from './terminals.ts';

let mainWindow: BrowserWindow | undefined;

const projects = new LocalProjects(path.join(app.getPath('userData'), 'local-projects.json'));

/**
 * MCP サーバー iolite は、Electron 本体を Node として動かして起動する（PC に Node がなくても動く）。
 * 開発中はソースの TypeScript をそのまま実行する。配布版での置き場所はステップ9で決める。
 */
const mcpServerScript = path.resolve(app.getAppPath(), '../../packages/mcp-iolite/src/server.ts');

/** エンジンの窓口。端末 ID を読んでから作る（app の準備ができたあと） */
let host: EngineHost | undefined;

async function createHost(): Promise<EngineHost> {
  // 端末 ID は端末ローカルに置く（ロックで「どの端末が使っているか」を見分ける）
  const device = await loadOrCreateDevice(path.join(app.getPath('userData'), 'device.json'));
  const h = new EngineHost({
    mcpServer: { command: process.execPath, args: [mcpServerScript], env: { ELECTRON_RUN_AS_NODE: '1' } },
    runtimeDir: path.join(app.getPath('temp'), 'iolite-runtime'),
    device,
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

function isDecision(v: unknown): v is PermissionDecision {
  if (typeof v !== 'object' || v === null) return false;
  const d = v as Record<string, unknown>;
  return d['behavior'] === 'allow' || (d['behavior'] === 'deny' && typeof d['message'] === 'string');
}

function registerIpc(): void {
  ipcMain.handle(IPC.listProjects, () => projects.list());

  ipcMain.handle(IPC.addProject, async () => {
    const options = { title: 'プロジェクトのフォルダを選ぶ', properties: ['openDirectory' as const] };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    const folder = result.filePaths[0];
    if (result.canceled || !folder) return undefined;
    return projects.add(folder);
  });

  ipcMain.handle(IPC.listThreads, async (_, projectId: unknown) =>
    engine().listThreads(await projects.get(str(projectId, 'projectId'))),
  );

  ipcMain.handle(IPC.createThread, async (_, projectId: unknown) =>
    engine().createThread(await projects.get(str(projectId, 'projectId'))),
  );

  ipcMain.handle(IPC.loadHistory, async (_, projectId: unknown, threadId: unknown) =>
    engine().loadHistory(await projects.get(str(projectId, 'projectId')), str(threadId, 'threadId')),
  );

  ipcMain.handle(IPC.send, async (_, projectId: unknown, threadId: unknown, text: unknown) =>
    engine().send(await projects.get(str(projectId, 'projectId')), str(threadId, 'threadId'), str(text, 'text')),
  );

  ipcMain.handle(IPC.respondPermission, (_, threadId: unknown, requestId: unknown, decision: unknown) => {
    if (!isDecision(decision)) throw new Error('許可の答えが正しくありません');
    engine().respondPermission(str(threadId, 'threadId'), str(requestId, 'requestId'), decision);
  });

  ipcMain.handle(IPC.interrupt, (_, threadId: unknown) => engine().interrupt(str(threadId, 'threadId')));

  const project = async (projectId: unknown) => projects.get(str(projectId, 'projectId'));

  // ロックと同期
  ipcMain.handle(IPC.lockStatus, async (_, projectId: unknown) => engine().lockStatus(await project(projectId)));
  ipcMain.handle(IPC.refreshLock, async (_, projectId: unknown) => engine().refreshLock(await project(projectId)));
  ipcMain.handle(IPC.takeOver, async (_, projectId: unknown) => engine().takeOver(await project(projectId)));
  ipcMain.handle(IPC.saveNow, async (_, projectId: unknown) =>
    engine().saveProject(await project(projectId), 'Iolite：手動で保存'),
  );

  // 差分パネル
  ipcMain.handle(IPC.listChanges, async (_, projectId: unknown) => engine().listChanges(await project(projectId)));
  ipcMain.handle(IPC.fileDiff, async (_, projectId: unknown, file: unknown) =>
    engine().fileDiff(await project(projectId), str(file, 'path')),
  );
  ipcMain.handle(IPC.acceptChange, async (_, projectId: unknown, file: unknown) =>
    engine().acceptChange(await project(projectId), str(file, 'path')),
  );
  ipcMain.handle(IPC.revertChange, async (_, projectId: unknown, file: unknown) =>
    engine().revertChange(await project(projectId), str(file, 'path')),
  );

  // ターミナル。開く場所は画面からは受け取らず、プロジェクトの登録から決める
  ipcMain.handle(IPC.terminalCreate, async (_, projectId: unknown, cols: unknown, rows: unknown) =>
    terminals.create((await project(projectId)).path, num(cols, 80), num(rows, 24)),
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
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 760,
    minHeight: 480,
    show: false,
    title: 'Iolite',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  mainWindow = win;
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = undefined;
    terminals.killAll();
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
  host = await createHost();
  registerIpc();
  createWindow();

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
  void (host?.shutdown() ?? Promise.resolve()).finally(() => app.quit());
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
