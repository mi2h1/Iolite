/** 通知領域のアイコン。押すとウィンドウを出し、右クリックで「開く」「終了」を選べる */
import { app, Menu, nativeImage, Tray } from 'electron';
import devIcon from '../../build/icon-dev-win.png?asset';
import icon from '../../build/icon-win.png?asset';

export function createTray(options: { dev: boolean; onOpen(): void; onQuit(): void }): Tray {
  const source = nativeImage.createFromPath(options.dev ? devIcon : icon);
  const image = nativeImage.createEmpty();
  // 画面の拡大率ごとの大きさを入れておく（1枚を縮めるとぼやける）
  for (const scaleFactor of [1, 1.25, 1.5, 2, 3]) {
    const size = Math.round(16 * scaleFactor);
    const buffer = source.resize({ width: size, height: size, quality: 'best' }).toPNG();
    image.addRepresentation({ scaleFactor, width: size, height: size, buffer });
  }
  const tray = new Tray(image);
  tray.setToolTip(app.getName());
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '開く', click: options.onOpen },
      { type: 'separator' },
      { label: '終了', click: options.onQuit },
    ]),
  );
  tray.on('click', options.onOpen);
  return tray;
}
