import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from './App.tsx';
import type { IoliteClient } from './client.ts';

const client: IoliteClient = {
  runtimeLabel: 'test-runtime',
  listProjects: async () => [],
  addProject: async () => undefined,
  listThreads: async () => [],
  createThread: async () => {
    throw new Error('not used');
  },
  renameThread: async () => {
    throw new Error('not used');
  },
  deleteThread: async () => {},
  loadHistory: async () => [],
  send: async () => {},
  respondPermission: async () => {},
  interrupt: async () => {},
  setRunSettings: async () => ({ permissionMode: 'default' }),
  onEvent: () => () => {},
  startImplementation: async () => {
    throw new Error('not used');
  },
  createProjectFromInbox: async () => {
    throw new Error('not used');
  },
  lockStatus: async () => ({ state: 'disabled' }),
  refreshLock: async () => ({ state: 'disabled' }),
  takeOver: async () => ({ state: 'disabled' }),
  saveNow: async () => {},
  onProjectEvent: () => () => {},
  listChanges: async () => [],
  fileDiff: async () => '',
  acceptChange: async () => {},
  revertChange: async () => {},
};

describe('App', () => {
  it('プロジェクトがないときは追加を促し、上の帯にメニューを出す', () => {
    const html = renderToString(<App client={client} />);
    expect(html).toContain('Iolite');
    expect(html).toContain('フォルダを追加');
    expect(html).toContain('aria-label="メニュー"');
  });
});
