/**
 * 画面なしのエンジンを起動する。
 *
 * 使い方：
 *   node packages/server/src/cli.ts --home <iolite-home> [--data <端末ローカルの置き場>]
 *        [--listen 127.0.0.1] [--port 47321] [--name <画面に出す名前>]
 *
 * 初めて起動すると、置き場に合言葉（token）を作る。アプリの「サーバー」の設定に入れてつなぐ。
 */
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { EngineHost, loadOrCreateDevice } from '@iolite/engine';
import { DEFAULT_PORT } from './protocol.ts';
import { EngineServer } from './server.ts';
import { engineBridgeHandler, ThreadBridge } from './thread-bridge.ts';

const { values } = parseArgs({
  options: {
    home: { type: 'string' },
    data: { type: 'string', default: path.join(homedir(), '.iolite-server') },
    listen: { type: 'string', default: '127.0.0.1' },
    port: { type: 'string', default: String(DEFAULT_PORT) },
    name: { type: 'string' },
  },
});

async function loadOrCreateToken(file: string): Promise<string> {
  if (!existsSync(file)) {
    await writeFile(file, `${randomBytes(32).toString('base64url')}\n`, { encoding: 'utf8', mode: 0o600 });
    console.log(`合言葉を作りました：${file}`);
  }
  // ほかのユーザーから読めないようにする（Windows では効かない）
  await chmod(file, 0o600);
  return (await readFile(file, 'utf8')).trim();
}

async function main(): Promise<void> {
  // エージェントを root で動かさない（AGENTS.md「セキュリティ」）
  if (process.getuid?.() === 0) throw new Error('root では動かしません。専用のユーザーで起動してください');
  if (!values.home) throw new Error('--home に iolite-home の場所を指定してください');
  const homePath = path.resolve(values.home);
  if (!existsSync(homePath)) throw new Error(`iolite-home が見つかりません：${homePath}`);
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('--port が正しくありません');

  const data = path.resolve(values.data);
  const runtimeDir = path.join(data, 'runtime');
  await mkdir(runtimeDir, { recursive: true, mode: 0o700 });
  const token = await loadOrCreateToken(path.join(data, 'token'));
  const loaded = await loadOrCreateDevice(path.join(data, 'device.json'));
  const device = values.name ? { ...loaded, name: values.name } : loaded;

  const bridge: ThreadBridge = new ThreadBridge(engineBridgeHandler(() => host));
  await bridge.listen(runtimeDir);
  const host = new EngineHost({
    mcpServer: {
      command: process.execPath,
      args: [path.resolve(import.meta.dirname, '../../mcp-iolite/src/server.ts')],
      env: bridge.env,
    },
    runtimeDir,
    device,
    workspace: { homePath, localPathsFile: path.join(data, 'project-paths.json') },
  });
  const server = new EngineServer({ host, token, name: device.name, address: values.listen, port, runtimeDir });
  const at = await server.listen();
  host.start();
  console.log(`Iolite サーバー「${device.name}」を開始しました：http://${at.address}:${at.port}`);

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    console.log('保存して終了します');
    await server.close();
    // セッションを閉じ、保存してロックを手放す
    await host.shutdown();
    bridge.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void stop());
  process.on('SIGTERM', () => void stop());
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
