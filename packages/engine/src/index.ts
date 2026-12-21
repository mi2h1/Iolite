import os from 'node:os';

/** エンジンが動いている端末の情報。ロックの「端末名」表示などに使う予定 */
export interface EngineInfo {
  name: 'iolite-engine';
  platform: NodeJS.Platform;
  hostname: string;
}

export function getEngineInfo(): EngineInfo {
  return {
    name: 'iolite-engine',
    platform: process.platform,
    hostname: os.hostname(),
  };
}
