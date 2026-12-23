/** 通知領域のアイコン。押すとウィンドウを出し、右クリックで「開く」「終了」を選べる */
import { app, Menu, nativeImage, nativeTheme, Tray } from 'electron';
// 小さい表示用のロゴ（packages/ui の logo-small.svg）を1色で塗ったもの
import blackIcon from '../../build/tray-black.png?asset';
import whiteIcon from '../../build/tray-white.png?asset';

/** 白いロゴ。タスクバーが明るい配色なら、見えるように黒にする（アプリのテーマではなく OS の配色で決める） */
const iconFile = () => (nativeTheme.shouldUseDarkColorsForSystemIntegratedUI ? whiteIcon : blackIcon);

function trayImage() {
  const source = nativeImage.createFromPath(iconFile());
  const image = nativeImage.createEmpty();
  // 画面の拡大率ごとの大きさを入れておく（1枚を縮めるとぼやける）
  for (const scaleFactor of [1, 1.25, 1.5, 2, 3]) {
    const size = Math.round(16 * scaleFactor);
    const buffer = source.resize({ width: size, height: size, quality: 'best' }).toPNG();
    image.addRepresentation({ scaleFactor, width: size, height: size, buffer });
  }
  return image;
}

export function createTray(options: { onOpen(): void; onQuit(): void }): Tray {
  const tray = new Tray(trayImage());
  const onTheme = () => {
    if (tray.isDestroyed()) nativeTheme.off('updated', onTheme);
    else tray.setImage(trayImage());
  };
  nativeTheme.on('updated', onTheme);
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
