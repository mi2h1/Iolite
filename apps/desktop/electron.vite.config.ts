import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

// ワークスペースのパッケージ（@iolite/*）は devDependencies に置き、main / preload に同梱させる。
export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          // MCP サーバー iolite も1つの JavaScript にまとめて、main と同じ所に置く（Electron 本体を Node として起動する）
          'mcp-server': resolve(__dirname, '../../packages/mcp-iolite/src/server.ts'),
        },
      },
    },
  },
  preload: {},
  renderer: {
    plugins: [react()],
    // 開発サーバーは必ずこの PC の中だけで待ち受ける（security-policy）
    server: { host: '127.0.0.1' },
  },
});
