import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Sidebar, type SidebarProps } from './Sidebar.tsx';

const none = () => undefined;
const thread = { id: 't1', title: '作業', status: 'active', createdAt: '2026-12-25T00:00:00Z', branch: 'iolite/t1' };

function render(patch: Partial<SidebarProps>) {
  const props = {
    projects: [{ id: 'p', name: 'p', kind: 'project', path: '/p' }],
    threadsByProject: { p: [thread] },
    expanded: new Set(['p']),
    busyThreads: new Set(),
    pendingByThread: {},
    askingThreads: new Set(),
    backgroundThreads: new Map(),
    unreadThreads: new Set(),
    erroredThreads: new Set(),
    canEdit: () => true,
    onToggleProject: none,
    onAddProject: none,
    onSelectThread: none,
    onNewThread: none,
    onRenameThread: none,
    onDeleteThread: none,
    onReorder: none,
    onMoveThread: none,
    ...patch,
  } as unknown as SidebarProps;
  return renderToString(<Sidebar {...props} />);
}

describe('Sidebar', () => {
  const background = new Map([['t1', 'command' as const]]);

  it('裏の作業が続いているスレッドは、未読でも作業中の表示にする', () => {
    const html = render({ backgroundThreads: background, unreadThreads: new Set(['t1']) });
    expect(html).toContain('title="バックグラウンドで実行中"');
    expect(html).toContain('実行中</span>');
    expect(render({})).not.toContain('実行中');
    const agent = render({ backgroundThreads: new Map([['t1', 'agent']]) });
    expect(agent).toContain('title="サブエージェントに依頼中"');
    expect(agent).toContain('依頼中</span>');
  });

  it('返答中と許可待ちは、裏の作業より先に出す', () => {
    expect(render({ backgroundThreads: background, busyThreads: new Set(['t1']) })).toContain('title="返答中"');
    const waiting = render({ backgroundThreads: background, pendingByThread: { t1: 1 } });
    expect(waiting).toContain('許可待ち');
    expect(waiting).not.toContain('実行中');
  });

  it('アイデア・タスク・プロジェクトの順に並べる', () => {
    const html = render({
      projects: [
        { id: 'inbox', name: 'アイデア', kind: 'inbox', path: '/h' },
        { id: 'tasks', name: 'タスク', kind: 'task', path: '/t' },
        { id: 'p', name: 'himaba', kind: 'project', path: '/p' },
      ] as SidebarProps['projects'],
    });
    const at = ['>アイデア<', '>タスク<', '>プロジェクト<', '>himaba<'].map((t) => html.indexOf(t));
    expect(at.every((n) => n >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });
});
