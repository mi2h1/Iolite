/**
 * ウィンドウの枠（タイトルバー）とメニュー。
 * - Windows・Linux：OS の最小化・最大化・閉じるボタンだけを残し（titleBarOverlay）、残りはアプリの上の帯が描く
 * - Mac：信号機の3つのボタンを残し（hiddenInset）、残りはアプリの上の帯が描く。メニューは OS のメニューバーに残す
 * OS のメニュー行は出さず、同じ操作は上の帯のメニューのボタンとキー操作で行う。
 */
import { type BrowserWindow, type BrowserWindowConstructorOptions, Menu, nativeTheme } from 'electron';

/** 上の帯の高さ（画面側の CSS と合わせる） */
const TITLE_BAR_HEIGHT = 40;
/** OS が描くボタンの部分の高さ。帯の下の線（1px）を隠さないよう、その分だけ低くする */
const OVERLAY_HEIGHT = TITLE_BAR_HEIGHT - 1;

/** 画面のメニューから送られてくる操作 */
export const APP_COMMANDS = ['reload', 'devtools', 'zoom-in', 'zoom-out', 'zoom-reset', 'fullscreen'] as const;
export type AppCommand = (typeof APP_COMMANDS)[number];

export const isAppCommand = (v: unknown): v is AppCommand =>
  typeof v === 'string' && (APP_COMMANDS as readonly string[]).includes(v);

/** 画面のテーマ。system は OS のダーク／ライトに合わせる。black は真っ黒（地は純黒、区切りは線だけ） */
export const THEMES = ['system', 'dark', 'light', 'black'] as const;
export type Theme = (typeof THEMES)[number];
export const isTheme = (v: unknown): v is Theme => typeof v === 'string' && (THEMES as readonly string[]).includes(v);

let currentTheme: Theme = 'system';

/**
 * テーマを当てる。ダーク・ライトの切り替えは Electron の themeSource で行い、画面の prefers-color-scheme にも効かせる
 * （ブラックはダークの上に、画面側で色を差し替える）
 */
export function applyTheme(theme: Theme): void {
  currentTheme = theme;
  nativeTheme.themeSource = theme === 'black' ? 'dark' : theme;
}

/** 窓の地の色（画面の --bg） */
function backgroundColor(): string {
  if (currentTheme === 'black') return '#000000';
  return nativeTheme.shouldUseDarkColors ? '#15151b' : '#f2f2f6';
}

/** OS が描くボタンの色を、画面の配色（styles.css の --bg と --text-2）に合わせる */
function overlayColors() {
  if (currentTheme === 'black') return { color: '#000000', symbolColor: '#b8b8b8', height: OVERLAY_HEIGHT };
  return nativeTheme.shouldUseDarkColors
    ? { color: '#15151b', symbolColor: '#b6b6c4', height: OVERLAY_HEIGHT }
    : { color: '#f2f2f6', symbolColor: '#44445a', height: OVERLAY_HEIGHT };
}

/** テーマを変えたあと、開いているウィンドウの地とボタンの色を合わせる */
export function refreshFrame(win: BrowserWindow): void {
  win.setBackgroundColor(backgroundColor());
  if (process.platform !== 'darwin') win.setTitleBarOverlay(overlayColors());
}

export function frameOptions(): BrowserWindowConstructorOptions {
  const backgroundColor_ = backgroundColor();
  if (process.platform === 'darwin') {
    return { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 13 }, backgroundColor: backgroundColor_ };
  }
  return { titleBarStyle: 'hidden', titleBarOverlay: overlayColors(), backgroundColor: backgroundColor_ };
}

export function runAppCommand(win: BrowserWindow, command: AppCommand): void {
  const wc = win.webContents;
  switch (command) {
    case 'reload':
      wc.reload();
      break;
    case 'devtools':
      wc.toggleDevTools();
      break;
    case 'zoom-in':
      wc.setZoomLevel(Math.min(wc.getZoomLevel() + 0.5, 3));
      break;
    case 'zoom-out':
      wc.setZoomLevel(Math.max(wc.getZoomLevel() - 0.5, -3));
      break;
    case 'zoom-reset':
      wc.setZoomLevel(0);
      break;
    case 'fullscreen':
      win.setFullScreen(!win.isFullScreen());
      break;
  }
}

/** メニュー行がない代わりに、よく使うキー操作をここで受ける（Mac は OS のメニューが受ける） */
function shortcutFor(input: Electron.Input): AppCommand | undefined {
  if (input.type !== 'keyDown') return undefined;
  const ctrl = input.control || input.meta;
  if (input.key === 'F5' || (ctrl && !input.shift && input.key.toLowerCase() === 'r')) return 'reload';
  if (input.key === 'F12' || (ctrl && input.shift && input.key.toLowerCase() === 'i')) return 'devtools';
  if (input.key === 'F11') return 'fullscreen';
  if (ctrl && (input.key === '=' || input.key === '+' || input.key === ';')) return 'zoom-in';
  if (ctrl && input.key === '-') return 'zoom-out';
  if (ctrl && input.key === '0') return 'zoom-reset';
  return undefined;
}

/** ウィンドウに枠の振る舞いを付ける */
export function setupFrame(win: BrowserWindow): void {
  if (process.platform === 'darwin') return;
  win.setMenuBarVisibility(false);
  // OS の配色が変わったら、ボタンの色も合わせる
  const onTheme = () => win.setTitleBarOverlay(overlayColors());
  nativeTheme.on('updated', onTheme);
  win.on('closed', () => nativeTheme.off('updated', onTheme));

  win.webContents.on('before-input-event', (e, input) => {
    const command = shortcutFor(input);
    if (!command) return;
    e.preventDefault();
    runAppCommand(win, command);
  });
}

/** OS のメニュー行を出さない（Mac は OS のメニューバーなので既定のまま残す） */
export function setupAppMenu(): void {
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
}
