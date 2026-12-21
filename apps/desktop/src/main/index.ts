import path, { join } from 'node:path';
import { EngineHost, type PermissionDecision } from '@iolite/engine';
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { IPC } from '../shared/ipc.ts';
import { LocalProjects } from './projects.ts';

let mainWindow: BrowserWindow | undefined;

const projects = new LocalProjects(path.join(app.getPath('userData'), 'local-projects.json'));

/**
 * MCP サーバー iolite は、Electron 本体を Node として動かして起動する（PC に Node がなくても動く）。
 * 開発中はソースの TypeScript をそのまま実行する。配布版での置き場所はステップ9で決める。
 */
const mcpServerScript = path.resolve(app.getAppPath(), '../../packages/mcp-iolite/src/server.ts');

const host = new EngineHost({
  mcpServer: { command: process.execPath, args: [mcpServerScript], env: { ELECTRON_RUN_AS_NODE: '1' } },
  runtimeDir: path.join(app.getPath('temp'), 'iolite-runtime'),
});

host.on((event) => mainWindow?.webContents.send(IPC.event, event));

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
    host.listThreads(await projects.get(str(projectId, 'projectId'))),
  );

  ipcMain.handle(IPC.createThread, async (_, projectId: unknown) =>
    host.createThread(await projects.get(str(projectId, 'projectId'))),
  );

  ipcMain.handle(IPC.loadHistory, async (_, projectId: unknown, threadId: unknown) =>
    host.loadHistory(await projects.get(str(projectId, 'projectId')), str(threadId, 'threadId')),
  );

  ipcMain.handle(IPC.send, async (_, projectId: unknown, threadId: unknown, text: unknown) =>
    host.send(await projects.get(str(projectId, 'projectId')), str(threadId, 'threadId'), str(text, 'text')),
  );

  ipcMain.handle(IPC.respondPermission, (_, threadId: unknown, requestId: unknown, decision: unknown) => {
    if (!isDecision(decision)) throw new Error('許可の答えが正しくありません');
    host.respondPermission(str(threadId, 'threadId'), str(requestId, 'requestId'), decision);
  });

  ipcMain.handle(IPC.interrupt, (_, threadId: unknown) => host.interrupt(str(threadId, 'threadId')));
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

void app.whenReady().then(() => {
  registerIpc();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// 終了するときは、動いているセッションを閉じてから終わる
let quitting = false;
app.on('before-quit', (e) => {
  if (quitting) return;
  e.preventDefault();
  quitting = true;
  void host.closeAll().finally(() => app.quit());
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
