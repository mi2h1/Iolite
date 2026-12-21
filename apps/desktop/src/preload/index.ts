import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type IoliteBridge } from '../shared/ipc.js';

const bridge: IoliteBridge = {
  getEngineInfo: () => ipcRenderer.invoke(IPC.engineInfo),
  versions: {
    electron: process.versions.electron,
    node: process.versions.node,
    chrome: process.versions.chrome,
  },
};

contextBridge.exposeInMainWorld('iolite', bridge);
