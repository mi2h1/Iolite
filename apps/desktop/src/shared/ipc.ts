import type { HostEvent, LogEntry, PermissionDecision, ProjectRef, ThreadRow } from '@iolite/engine';

/** main と preload で共有する IPC のチャンネル名 */
export const IPC = {
  listProjects: 'projects:list',
  addProject: 'projects:add',
  listThreads: 'threads:list',
  createThread: 'threads:create',
  loadHistory: 'threads:history',
  send: 'chat:send',
  respondPermission: 'chat:permission',
  interrupt: 'chat:interrupt',
  event: 'host:event',
} as const;

/** preload が画面（renderer）に公開する API。画面の IoliteClient から runtimeLabel を除いたもの */
export interface IoliteBridge {
  versions: { electron: string; node: string; chrome: string };
  platform: string;
  listProjects(): Promise<ProjectRef[]>;
  addProject(): Promise<ProjectRef | undefined>;
  listThreads(projectId: string): Promise<ThreadRow[]>;
  createThread(projectId: string): Promise<ThreadRow>;
  loadHistory(projectId: string, threadId: string): Promise<LogEntry[]>;
  send(projectId: string, threadId: string, text: string): Promise<void>;
  respondPermission(threadId: string, requestId: string, decision: PermissionDecision): Promise<void>;
  interrupt(threadId: string): Promise<void>;
  onEvent(listener: (event: HostEvent) => void): () => void;
}
