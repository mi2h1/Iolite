import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

// ワークスペースのパッケージ（@iolite/*）は devDependencies に置き、main / preload に同梱させる。
export default defineConfig({
  main: {},
  preload: {},
  renderer: {
    plugins: [react()],
    // 開発サーバーは必ずこの PC の中だけで待ち受ける（security-policy）
    server: { host: '127.0.0.1' },
  },
});
