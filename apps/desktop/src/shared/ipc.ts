import type { EngineInfo } from '@iolite/engine';

/** main と preload で共有する IPC のチャンネル名 */
export const IPC = {
  engineInfo: 'engine:info',
} as const;

/** preload が画面（renderer）に公開する API */
export interface IoliteBridge {
  getEngineInfo(): Promise<EngineInfo>;
  versions: { electron: string; node: string; chrome: string };
}
