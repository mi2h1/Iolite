import type { HostEvent } from '@iolite/engine';
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { IPC, type IoliteBridge } from '../shared/ipc.ts';

const bridge: IoliteBridge = {
  versions: {
    electron: process.versions.electron,
    node: process.versions.node,
    chrome: process.versions.chrome,
  },
  platform: process.platform,
  listProjects: () => ipcRenderer.invoke(IPC.listProjects),
  addProject: () => ipcRenderer.invoke(IPC.addProject),
  listThreads: (projectId) => ipcRenderer.invoke(IPC.listThreads, projectId),
  createThread: (projectId) => ipcRenderer.invoke(IPC.createThread, projectId),
  loadHistory: (projectId, threadId) => ipcRenderer.invoke(IPC.loadHistory, projectId, threadId),
  send: (projectId, threadId, text) => ipcRenderer.invoke(IPC.send, projectId, threadId, text),
  respondPermission: (threadId, requestId, decision) =>
    ipcRenderer.invoke(IPC.respondPermission, threadId, requestId, decision),
  interrupt: (threadId) => ipcRenderer.invoke(IPC.interrupt, threadId),
  onEvent: (listener) => {
    const handler = (_: IpcRendererEvent, event: HostEvent) => listener(event);
    ipcRenderer.on(IPC.event, handler);
    return () => ipcRenderer.removeListener(IPC.event, handler);
  },
};

contextBridge.exposeInMainWorld('iolite', bridge);
