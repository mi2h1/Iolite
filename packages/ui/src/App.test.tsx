import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from './App.tsx';

describe('App', () => {
  it('アプリ名と実行環境を表示する', () => {
    const html = renderToString(<App runtimeLabel="test-runtime" />);
    expect(html).toContain('Iolite');
    expect(html).toContain('test-runtime');
  });
});
