import type { IoliteBridge } from '../shared/ipc.js';

declare global {
  interface Window {
    iolite: IoliteBridge;
  }
}

export {};
