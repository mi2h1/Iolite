import { App, type IoliteClient } from '@iolite/ui';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

const bridge = window.iolite;
const client: IoliteClient = {
  ...bridge,
  runtimeLabel: `Electron ${bridge.versions.electron} / ${bridge.platform}`,
};

const container = document.getElementById('root');
if (!container) throw new Error('#root が見つかりません');

createRoot(container).render(
  <StrictMode>
    <App client={client} />
  </StrictMode>,
);
