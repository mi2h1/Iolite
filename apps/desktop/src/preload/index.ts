import { VISUAL_FRAME_URL } from '@iolite/ui/visual-frame';
import type { HostEvent, HostProjectEvent } from '@iolite/engine';
import type { CloseAction, PreviewPaneState, ServerState, TerminalEvent, UpdateState } from '@iolite/ui';
import { contextBridge, ipcRenderer, type IpcRendererEvent, webUtils } from 'electron';
import { IPC, type IoliteBridge } from '../shared/ipc.ts';

const bridge: IoliteBridge = {
  versions: {
    electron: process.versions.electron,
    node: process.versions.node,
    chrome: process.versions.chrome,
  },
  platform: process.platform,
  appCommand: (command) => ipcRenderer.send(IPC.appCommand, command),
  appInfo: () => ipcRenderer.invoke(IPC.appInfo),
  setup: {
    status: () => ipcRenderer.invoke(IPC.setupStatus),
    needed: () => ipcRenderer.invoke(IPC.setupNeeded),
    inspect: (base) => ipcRenderer.invoke(IPC.setupInspect, base),
    pickFolder: () => ipcRenderer.invoke(IPC.setupPickFolder),
    apply: (options) => ipcRenderer.invoke(IPC.setupApply, options),
  },
  links: {
    resolve: (projectId, threadId, href) => ipcRenderer.invoke(IPC.linkResolve, projectId, threadId, href),
    open: (projectId, threadId, href, how) => ipcRenderer.invoke(IPC.linkOpen, projectId, threadId, href, how ?? 'pane'),
    reveal: (projectId, threadId, href) => ipcRenderer.invoke(IPC.linkReveal, projectId, threadId, href),
    copy: (text) => ipcRenderer.send(IPC.clipboardWrite, text),
  },
  preview: {
    setBounds: (bounds) => ipcRenderer.send(IPC.previewBounds, bounds),
    open: (target) => ipcRenderer.invoke(IPC.previewOpen, target),
    state: () => ipcRenderer.invoke(IPC.previewState),
    nav: (action) => ipcRenderer.send(IPC.previewNav, action),
    capture: () => ipcRenderer.invoke(IPC.previewCapture),
    tab: (action, tabId) => ipcRenderer.invoke(IPC.previewTab, action, tabId),
    mute: (muted) => ipcRenderer.invoke(IPC.previewMute, muted),
    resize: (preset, colorScheme) => ipcRenderer.invoke(IPC.previewResize, preset, colorScheme),
    onState: (listener) => {
      const handler = (_: IpcRendererEvent, state: PreviewPaneState) => listener(state);
      ipcRenderer.on(IPC.previewEvent, handler);
      return () => ipcRenderer.removeListener(IPC.previewEvent, handler);
    },
    onShow: (listener) => {
      const handler = () => listener();
      ipcRenderer.on(IPC.previewShow, handler);
      return () => ipcRenderer.removeListener(IPC.previewShow, handler);
    },
  },
  updates: {
    state: () => ipcRenderer.invoke(IPC.updateState),
    check: () => ipcRenderer.invoke(IPC.updateCheck),
    install: () => ipcRenderer.send(IPC.updateInstall),
    onChange: (listener) => {
      const handler = (_: IpcRendererEvent, state: UpdateState) => listener(state);
      ipcRenderer.on(IPC.updateEvent, handler);
      return () => ipcRenderer.removeListener(IPC.updateEvent, handler);
    },
  },
  agentStatus: () => ipcRenderer.invoke(IPC.agentStatus),
  agentUsage: () => ipcRenderer.invoke(IPC.agentUsage),
  agentModels: () => ipcRenderer.invoke(IPC.agentModels),
  rules: {
    get: (projectId) => ipcRenderer.invoke(IPC.rules, projectId),
    save: (projectId, scope, text) => ipcRenderer.invoke(IPC.saveRules, projectId, scope, text),
    answer: (projectId, id, accept, rule) => ipcRenderer.invoke(IPC.answerRule, projectId, id, accept, rule),
  },
  cli: {
    check: () => ipcRenderer.invoke(IPC.cliCheck),
    update: () => ipcRenderer.invoke(IPC.cliUpdate),
  },
  agentStatuses: () => ipcRenderer.invoke(IPC.agentStatuses),
  agyUsage: () => ipcRenderer.invoke(IPC.agyUsage),
  agyModels: () => ipcRenderer.invoke(IPC.agyModels),
  switchAgent: (projectId, threadId, agent) => ipcRenderer.invoke(IPC.switchAgent, projectId, threadId, agent),
  viewState: {
    load: () => ipcRenderer.invoke(IPC.loadViewState),
    set: (key, value) => ipcRenderer.send(IPC.setViewState, key, value),
  },
  theme: {
    get: () => ipcRenderer.invoke(IPC.getTheme),
    set: (theme) => ipcRenderer.invoke(IPC.setTheme, theme),
  },
  // Mac は、閉じても Dock に残るのがふつうなので設定を出さない
  ...(process.platform === 'darwin'
    ? {}
    : {
        closeAction: {
          get: () => ipcRenderer.invoke(IPC.getCloseAction),
          set: (action: CloseAction) => ipcRenderer.invoke(IPC.setCloseAction, action),
        },
      }),
  server: {
    state: () => ipcRenderer.invoke(IPC.serverState),
    save: (options) => ipcRenderer.invoke(IPC.serverSave, options),
    onChange: (listener) => {
      const handler = (_: IpcRendererEvent, state: ServerState) => listener(state);
      ipcRenderer.on(IPC.serverEvent, handler);
      return () => ipcRenderer.removeListener(IPC.serverEvent, handler);
    },
    onReset: (listener) => {
      const handler = () => listener();
      ipcRenderer.on(IPC.serverReset, handler);
      return () => ipcRenderer.removeListener(IPC.serverReset, handler);
    },
  },
  visualFrameUrl: VISUAL_FRAME_URL,
  openThread: (projectId, threadId) => ipcRenderer.invoke(IPC.openThread, projectId, threadId),
  cloneProject: (url) => ipcRenderer.invoke(IPC.cloneProject, url),
  listProjects: () => ipcRenderer.invoke(IPC.listProjects),
  addProject: () => ipcRenderer.invoke(IPC.addProject),
  addProjectAt: (folder, copy) => ipcRenderer.invoke(IPC.addProjectAt, folder, copy),
  ioliteFolder: {
    state: () => ipcRenderer.invoke(IPC.folderState),
    pick: () => ipcRenderer.invoke(IPC.folderPick),
    apply: (base, items) => ipcRenderer.invoke(IPC.folderApply, base, items),
    cancel: () => ipcRenderer.send(IPC.folderCancel),
    onProgress: (listener) => {
      const handler = (_: unknown, p: Parameters<typeof listener>[0]) => listener(p);
      ipcRenderer.on(IPC.folderProgress, handler);
      return () => ipcRenderer.off(IPC.folderProgress, handler);
    },
  },
  claudeImport: {
    list: () => ipcRenderer.invoke(IPC.claudeImportList),
    run: (projectId, sessionIds, memory, orient) =>
      ipcRenderer.invoke(IPC.claudeImportRun, projectId, sessionIds, memory, orient ?? false),
    addFolder: (folder, copy) => ipcRenderer.invoke(IPC.claudeImportAddFolder, folder, copy),
  },
  listThreads: (projectId) => ipcRenderer.invoke(IPC.listThreads, projectId),
  createTask: (options) => ipcRenderer.invoke(IPC.createTask, options),
  createThread: (projectId) => ipcRenderer.invoke(IPC.createThread, projectId),
  currentBranch: (projectId) => ipcRenderer.invoke(IPC.currentBranch, projectId),
  switchBranch: (projectId, branch) => ipcRenderer.invoke(IPC.switchBranch, projectId, branch),
  listBranches: (projectId, threadId) => ipcRenderer.invoke(IPC.listBranches, projectId, threadId),
  taskFolder: (threadId) => ipcRenderer.invoke(IPC.taskFolder, threadId),
  setWorkBranch: (projectId, threadId, branch, switchFolder) =>
    ipcRenderer.invoke(IPC.setWorkBranch, projectId, threadId, branch, switchFolder),
  listFolders: (projectId) => ipcRenderer.invoke(IPC.listFolders, projectId),
  setThreadFolder: (projectId, threadId, folder) => ipcRenderer.invoke(IPC.setThreadFolder, projectId, threadId, folder ?? null),
  renameThread: (projectId, threadId, title) => ipcRenderer.invoke(IPC.renameThread, projectId, threadId, title),
  deleteThread: (projectId, threadId) => ipcRenderer.invoke(IPC.deleteThread, projectId, threadId),
  archiveThread: (projectId, threadId, archived) => ipcRenderer.invoke(IPC.archiveThread, projectId, threadId, archived),
  listArchived: () => ipcRenderer.invoke(IPC.listArchived),
  setThreadParent: (projectId, threadId, parentId) => ipcRenderer.invoke(IPC.setThreadParent, projectId, threadId, parentId ?? null),
  loadHistory: (projectId, threadId) => ipcRenderer.invoke(IPC.loadHistory, projectId, threadId),
  send: (projectId, threadId, text, attachmentIds) =>
    ipcRenderer.invoke(IPC.send, projectId, threadId, text, attachmentIds ?? []),
  attachments: {
    pick: () => ipcRenderer.invoke(IPC.attachPick),
    fromFiles: (files) =>
      Promise.all(
        files.map(async (file) => {
          // ドロップされたファイルは場所がある。貼り付けた画像は場所がないので中身を送る
          const filePath = webUtils.getPathForFile(file);
          if (filePath) return ipcRenderer.invoke(IPC.attachPath, filePath);
          const ext = file.type.split('/')[1] ?? 'bin';
          const name = file.name || `貼り付け.${ext === 'jpeg' ? 'jpg' : ext}`;
          return ipcRenderer.invoke(IPC.attachBytes, name, file.type, new Uint8Array(await file.arrayBuffer()));
        }),
      ),
    discard: (id) => ipcRenderer.invoke(IPC.attachDiscard, id),
    fromPath: (filePath) => ipcRenderer.invoke(IPC.attachPath, filePath),
  },
  respondPermission: (threadId, requestId, decision) =>
    ipcRenderer.invoke(IPC.respondPermission, threadId, requestId, decision),
  interrupt: (threadId) => ipcRenderer.invoke(IPC.interrupt, threadId),
  sendQueuedNow: (threadId) => ipcRenderer.invoke(IPC.sendQueuedNow, threadId),
  cancelQueued: (threadId, id) => ipcRenderer.invoke(IPC.cancelQueued, threadId, id),
  setRunSettings: (projectId, threadId, patch) => ipcRenderer.invoke(IPC.setRunSettings, projectId, threadId, patch),
  onEvent: (listener) => {
    const handler = (_: IpcRendererEvent, event: HostEvent) => listener(event);
    ipcRenderer.on(IPC.event, handler);
    return () => ipcRenderer.removeListener(IPC.event, handler);
  },
  startImplementation: (projectId, threadId) => ipcRenderer.invoke(IPC.startImplementation, projectId, threadId),
  pickProjectFolder: (purpose) => ipcRenderer.invoke(IPC.pickProjectFolder, purpose),
  createProject: (options) => ipcRenderer.invoke(IPC.createProject, options),
  createProjectFromInbox: (threadId, options) => ipcRenderer.invoke(IPC.createProjectFromInbox, threadId, options),
  lockStatus: (projectId) => ipcRenderer.invoke(IPC.lockStatus, projectId),
  refreshLock: (projectId) => ipcRenderer.invoke(IPC.refreshLock, projectId),
  takeOver: (projectId) => ipcRenderer.invoke(IPC.takeOver, projectId),
  saveNow: (projectId) => ipcRenderer.invoke(IPC.saveNow, projectId),
  onProjectEvent: (listener) => {
    const handler = (_: IpcRendererEvent, event: HostProjectEvent) => listener(event);
    ipcRenderer.on(IPC.projectEvent, handler);
    return () => ipcRenderer.removeListener(IPC.projectEvent, handler);
  },
  listChanges: (projectId, threadId) => ipcRenderer.invoke(IPC.listChanges, projectId, threadId),
  fileDiff: (projectId, file, threadId) => ipcRenderer.invoke(IPC.fileDiff, projectId, file, threadId),
  acceptChange: (projectId, file, threadId) => ipcRenderer.invoke(IPC.acceptChange, projectId, file, threadId),
  revertChange: (projectId, file, threadId) => ipcRenderer.invoke(IPC.revertChange, projectId, file, threadId),
  terminal: {
    create: (projectId, cols, rows, threadId, run) =>
      ipcRenderer.invoke(IPC.terminalCreate, projectId, cols, rows, threadId, run),
    write: (id, data) => ipcRenderer.send(IPC.terminalWrite, id, data),
    resize: (id, cols, rows) => ipcRenderer.send(IPC.terminalResize, id, cols, rows),
    kill: (id) => ipcRenderer.send(IPC.terminalKill, id),
    onEvent: (listener) => {
      const handler = (_: IpcRendererEvent, event: TerminalEvent) => listener(event);
      ipcRenderer.on(IPC.terminalEvent, handler);
      return () => ipcRenderer.removeListener(IPC.terminalEvent, handler);
    },
  },
};

contextBridge.exposeInMainWorld('iolite', bridge);
