import type { IoliteBridge } from '../shared/ipc.ts';

declare global {
  interface Window {
    iolite: IoliteBridge;
  }
}

export {};
