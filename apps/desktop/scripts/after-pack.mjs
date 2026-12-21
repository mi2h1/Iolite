// electron-builder の afterPack：Mac で node-pty の spawn-helper に実行の権限を付ける。
// npm に置かれた node-pty 1.1.0 は spawn-helper が実行できない権限（644）のままで、
// そのままだとターミナルを開くときに「posix_spawnp failed」になるため。
import { chmodSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

export default async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const app = `${context.packager.appInfo.productFilename}.app`;
  const prebuilds = path.join(
    context.appOutDir, app, 'Contents', 'Resources', 'app.asar.unpacked',
    'node_modules', 'node-pty', 'prebuilds',
  );
  if (!existsSync(prebuilds)) throw new Error(`node-pty が見つかりません：${prebuilds}`);
  for (const dir of readdirSync(prebuilds)) {
    const helper = path.join(prebuilds, dir, 'spawn-helper');
    if (existsSync(helper)) chmodSync(helper, 0o755);
  }
}
