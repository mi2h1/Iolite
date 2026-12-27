import os from 'node:os';

export * from './agents/types.ts';
export {
  ClaudeCodeSession,
  buildClaudeArgs,
  type ClaudeCodeSessionOptions,
} from './agents/claude-code/session.ts';
export { resolveClaudeBinary } from './agents/claude-code/resolve-binary.ts';
export {
  claudeAuthStatus,
  isNotLoggedInMessage,
  parseAuthStatus,
  type AgentAuthStatus,
} from './agents/claude-code/auth.ts';
export {
  StateStore,
  STATE_BRANCH,
  STATE_DIR,
  type PullResult,
  type PushResult,
  type StateStoreOptions,
} from './store/state-store.ts';
export { collectEnvSecrets, redactDeep, redactText } from './store/redact.ts';
export { GitError, git, runGit } from './store/git.ts';
export * from './threads/summary.ts';
export * from './threads/log.ts';
export {
  ThreadStore,
  newThreadId,
  type ThreadMeta,
  type ThreadState,
} from './threads/thread-store.ts';
export {
  ThreadSession,
  DEFAULT_THREAD_SETTINGS,
  IOLITE_TOOLS,
  type AgentFactory,
  type AgentLaunch,
  type SwapReason,
  type ThreadEvent,
  type ThreadSessionOptions,
  type ThreadSessionSettings,
} from './threads/thread-session.ts';
export {
  buildResumePacket,
  recentTurnCount,
  withTurnReminder,
  TURN_REMINDER,
} from './threads/resume-packet.ts';
export { takeGitSnapshot, type GitSnapshot } from './threads/git-state.ts';
export {
  EngineHost,
  DEFAULT_THREAD_TITLE,
  type EngineHostOptions,
  type HostEvent,
  type HostProjectEvent,
  type RulesView,
  type LockView,
  type HostThreadEvent,
  type ProjectRef,
  type ThreadRow,
  type ClaudeImportGroup,
  type FolderHead,
  type NewProjectOptions,
  type TaskFolderInfo,
} from './host/engine-host.ts';
export * from './import/claude-sessions.ts';
export {
  ProjectSync,
  loadOrCreateDevice,
  LOCK_FILE,
  DEFAULT_STALE_MS,
  type DeviceInfo,
  type LockInfo,
  type LockStatus,
} from './sync/project-sync.ts';
export {
  Workspace,
  INBOX_ID,
  INBOX_NAME,
  TASKS_ID,
  TASKS_NAME,
  normalizeRepoUrl,
  projectIdFor,
  readLocalFolders,
  writeLocalFolders,
  type ProjectListing,
  type WorkspaceProject,
} from './workspace/workspace.ts';
export {
  checkNewBase,
  copyClaudeMemory,
  copyFolders,
  planRelocation,
  projectsBase,
  relativeInside,
  relinkOutside,
  type CopyProgress,
  type RelocateItem,
} from './workspace/relocate.ts';
export { ensureWorktree, worktreePathFor, branchForThread, pushThreadBranches } from './workspace/worktrees.ts';
export { cloneRepository, createRepository, type FolderInfo, inspectFolder, repoFolderName, validateBranchName, validateProjectName } from './workspace/new-project.ts';
export {
  acceptChange,
  fileDiff,
  listChanges,
  parseStatus,
  revertChange,
  type ChangeStatus,
  type FileChange,
} from './host/changes.ts';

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
export * from './workspace/setup.ts';
export * from './threads/plan.ts';
export { type ClaudeModelInfo, fetchClaudeModels, fetchClaudeUsage, parseModels, parseUsageWindows } from './agents/claude-code/usage.ts';
export { type AgyModelInfo, type AgyUsageGroup, parseAgyModels, parseAgyUsage } from './agents/antigravity/status.ts';
export { resolveAgyBinary } from './agents/antigravity/resolve-binary.ts';
export type { CliVersionInfo } from './agents/claude-code/cli-update.ts';
export type { RuleProposal, Rules, RuleScope } from './threads/rules.ts';
export { claudeStoreDirFor } from './import/claude-sessions.ts';
export { taskBase } from './workspace/tasks.ts';
