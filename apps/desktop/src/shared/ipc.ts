import type { IoliteClient } from '@iolite/ui';

/** main と preload で共有する IPC のチャンネル名 */
export const IPC = {
  listProjects: 'projects:list',
  addProject: 'projects:add',
  claudeImportList: 'claude-import:list',
  claudeImportRun: 'claude-import:run',
  claudeImportAddFolder: 'claude-import:add-folder',
  listThreads: 'threads:list',
  createThread: 'threads:create',
  renameThread: 'threads:rename',
  currentBranch: 'projects:branch',
  deleteThread: 'threads:delete',
  loadHistory: 'threads:history',
  send: 'chat:send',
  respondPermission: 'chat:permission',
  interrupt: 'chat:interrupt',
  setRunSettings: 'chat:run-settings',
  attachPick: 'attach:pick',
  attachPath: 'attach:path',
  attachBytes: 'attach:bytes',
  attachDiscard: 'attach:discard',
  event: 'host:event',
  projectEvent: 'host:project-event',
  lockStatus: 'lock:status',
  refreshLock: 'lock:refresh',
  takeOver: 'lock:take-over',
  saveNow: 'sync:save-now',
  startImplementation: 'threads:start-implementation',
  createProjectFromInbox: 'inbox:create-project',
  listChanges: 'changes:list',
  fileDiff: 'changes:diff',
  acceptChange: 'changes:accept',
  revertChange: 'changes:revert',
  terminalCreate: 'terminal:create',
  terminalWrite: 'terminal:write',
  terminalResize: 'terminal:resize',
  terminalKill: 'terminal:kill',
  terminalEvent: 'terminal:event',
  appCommand: 'app:command',
  appInfo: 'app:info',
  setupStatus: 'setup:status',
  setupNeeded: 'setup:needed',
  setupInspect: 'setup:inspect',
  setupPickFolder: 'setup:pick-folder',
  setupApply: 'setup:apply',
  updateState: 'update:state',
  updateCheck: 'update:check',
  updateInstall: 'update:install',
  updateEvent: 'update:event',
  agentStatus: 'agent:status',
} as const;

/** preload が画面（renderer）に公開する API。画面の IoliteClient から runtimeLabel を除き、実行環境の情報を足したもの */
export type IoliteBridge = Omit<IoliteClient, 'runtimeLabel'> & {
  versions: { electron: string; node: string; chrome: string };
  platform: string;
};
