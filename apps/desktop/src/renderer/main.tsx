import { App, initViewStore, type IoliteClient } from '@iolite/ui';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

const bridge = window.iolite;
// 切り替えると画面が読み直されるので、起動時に一度だけ見ればよい
const serverMode = (await bridge.server?.state())?.enabled === true;
initViewStore({ initial: await bridge.viewState.load(), set: bridge.viewState.set });
const client: IoliteClient = {
  ...bridge,
  runtimeLabel: `Electron ${bridge.versions.electron} / ${bridge.platform}`,
  serverMode,
  // サーバーモードでは、端末の中のエンジンやフォルダを使う機能を出さない
  ...(serverMode ? { setup: undefined, claudeImport: undefined, terminal: undefined } : {}),
};

const container = document.getElementById('root');
if (!container) throw new Error('#root が見つかりません');

createRoot(container).render(
  <StrictMode>
    <App client={client} />
  </StrictMode>,
);
