import { App } from '@iolite/ui';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';

function Root() {
  const { versions } = window.iolite;
  const [label, setLabel] = useState(`Electron ${versions.electron}`);

  useEffect(() => {
    void window.iolite.getEngineInfo().then((info) => {
      setLabel(
        `Electron ${versions.electron} / Node ${versions.node} / ${info.platform} / ${info.hostname}`,
      );
    });
  }, [versions]);

  return <App runtimeLabel={label} />;
}

const container = document.getElementById('root');
if (!container) throw new Error('#root が見つかりません');

createRoot(container).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
