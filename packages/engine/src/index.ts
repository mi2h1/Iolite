import os from 'node:os';

export type * from './agents/types.ts';
export {
  ClaudeCodeSession,
  buildClaudeArgs,
  type ClaudeCodeSessionOptions,
  type ClaudePermissionMode,
} from './agents/claude-code/session.ts';
export { resolveClaudeBinary } from './agents/claude-code/resolve-binary.ts';
export {
  StateStore,
  STATE_BRANCH,
  STATE_DIR,
  type PullResult,
  type PushResult,
  type StateStoreOptions,
} from './store/state-store.ts';
export { collectEnvSecrets, redactDeep, redactText } from './store/redact.ts';
export { GitError } from './store/git.ts';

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
