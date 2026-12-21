/**
 * ブラウザペイン：右のパネルに重ねる、アプリの中のブラウザ（WebContentsView）。
 * - 開けるのは、この PC の開発サーバー（localhost・127.0.0.1・[::1]）と、決まったフォルダの中のファイルだけ。
 *   それ以外のサイトは、ふだん使っているブラウザで開く
 * - 中のページは Iolite から切り離す（preload なし・sandbox・Node なし・専用のセッション）
 * - Claude は MCP サーバー iolite の道具から、開く・画面を見る・クリック・入力・スクロール・文字とコンソールを読む
 */
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  PreviewConsoleEntry,
  PreviewMethod,
  PreviewRequest,
  PreviewShot,
  PreviewState,
} from '@iolite/mcp-iolite/preview-protocol';
import { type BrowserWindow, session, shell, WebContentsView } from 'electron';
import { isAllowedPreviewUrl, toPreviewUrl } from './preview-url.ts';

/** スクリーンショットの長い辺の上限（Claude に渡す画像の大きさを抑える） */
const SHOT_MAX = 1568;
/** 覚えておくコンソールの行数 */
const CONSOLE_MAX = 200;

export interface BrowserPaneOptions {
  /** ファイルを開いてよいフォルダ（そのときどきで変わるので、関数で受け取る） */
  allowedRoots(): string[];
  /** 相対の場所を解決する基準（開いているスレッドの作業フォルダ） */
  baseDir(): string | undefined;
  /** 画面にペインを出す（右のパネルのブラウザのタブを開く） */
  show(): void;
  /** ペインの様子が変わった（アドレスの欄などに出す） */
  onState(state: PreviewState): void;
}

export class BrowserPane {
  readonly #win: () => BrowserWindow | undefined;
  readonly #opts: BrowserPaneOptions;
  #view: WebContentsView | undefined;
  #bounds: { x: number; y: number; width: number; height: number } | undefined;
  #console: PreviewConsoleEntry[] = [];
  #server: Server | undefined;
  #address = '';
  readonly #token = randomBytes(32).toString('hex');
  #boundsWaiters: (() => void)[] = [];

  /** win：ペインを重ねるウィンドウ（ウィンドウより先に作るので、あとから受け取る） */
  constructor(win: () => BrowserWindow | undefined, options: BrowserPaneOptions) {
    this.#win = win;
    this.#opts = options;
  }

  /** MCP サーバーに渡す環境変数（通り道と合言葉） */
  get env(): Record<string, string> {
    return { IOLITE_PREVIEW_SOCKET: this.#address, IOLITE_PREVIEW_TOKEN: this.#token };
  }

  #ensureView(): WebContentsView {
    if (this.#view) return this.#view;
    const win = this.#win();
    if (!win) throw new Error('ウィンドウがまだありません');
    const ses = session.fromPartition('persist:iolite-preview');
    // カメラ・マイク・通知などは許可しない
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    const view = new WebContentsView({
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, session: ses },
    });
    const wc = view.webContents;
    wc.setWindowOpenHandler(({ url }) => {
      if (isAllowedPreviewUrl(url, this.#opts.allowedRoots())) void wc.loadURL(url);
      else if (/^https?:/i.test(url)) void shell.openExternal(url);
      return { action: 'deny' };
    });
    const guard = (e: Electron.Event, url: string) => {
      if (isAllowedPreviewUrl(url, this.#opts.allowedRoots())) return;
      e.preventDefault();
      if (/^https?:/i.test(url)) void shell.openExternal(url);
    };
    wc.on('will-navigate', guard);
    wc.on('will-redirect', guard);
    wc.on('console-message', (event) => {
      const level = event.level === 'warning' ? 'warning' : event.level === 'error' ? 'error' : event.level === 'info' ? 'info' : 'log';
      this.#console.push({ level, text: event.message.slice(0, 2000), source: event.sourceId, line: event.lineNumber });
      if (this.#console.length > CONSOLE_MAX) this.#console.splice(0, this.#console.length - CONSOLE_MAX);
    });
    const emit = () => this.#opts.onState(this.state());
    wc.on('did-start-loading', emit);
    wc.on('did-stop-loading', emit);
    wc.on('did-navigate', emit);
    wc.on('did-navigate-in-page', emit);
    wc.on('page-title-updated', emit);
    win.contentView.addChildView(view);
    view.setVisible(false);
    this.#view = view;
    return view;
  }

  state(): PreviewState {
    const wc = this.#view?.webContents;
    return {
      url: wc?.getURL() ?? '',
      title: wc?.getTitle() ?? '',
      loading: wc?.isLoading() ?? false,
      canGoBack: wc?.navigationHistory.canGoBack() ?? false,
      canGoForward: wc?.navigationHistory.canGoForward() ?? false,
    };
  }

  /** 画面のどこに出すか（右のパネルの中の場所）。null で隠す */
  setBounds(bounds: { x: number; y: number; width: number; height: number } | null): void {
    // 画面の拡大・縮小をしていると、ページの px とウィンドウの座標がずれるので合わせる
    const zoom = this.#win()?.webContents.getZoomFactor() ?? 1;
    this.#bounds =
      bounds && bounds.width > 0 && bounds.height > 0
        ? {
            x: Math.round(bounds.x * zoom),
            y: Math.round(bounds.y * zoom),
            width: Math.round(bounds.width * zoom),
            height: Math.round(bounds.height * zoom),
          }
        : undefined;
    if (this.#bounds && !this.#view) this.#ensureView();
    const view = this.#view;
    if (view) {
      if (this.#bounds) {
        view.setBounds(this.#bounds);
        view.setVisible(true);
      } else {
        view.setVisible(false);
      }
    }
    if (this.#bounds) for (const w of this.#boundsWaiters.splice(0)) w();
  }

  /** ペインを画面に出して、場所が決まるまで待つ */
  async #showAndWait(): Promise<void> {
    this.#ensureView();
    if (this.#bounds) return;
    this.#opts.show();
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 3000);
      this.#boundsWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  /** 開く（画面のアドレスの欄からも、Claude からも） */
  async open(target: string): Promise<PreviewState> {
    const url = toPreviewUrl(target, this.#opts.baseDir());
    if (!isAllowedPreviewUrl(url, this.#opts.allowedRoots())) {
      if (/^https?:/i.test(url)) {
        void shell.openExternal(url);
        throw new Error(`${url} はアプリの中では開けないため、ふだんのブラウザで開きました（開けるのは localhost と作業フォルダの中のファイル）`);
      }
      throw new Error(`開けない場所です：${url}（開けるのは localhost と作業フォルダの中のファイル）`);
    }
    if (url.startsWith('file:') && !existsSync(fileURLToPath(url))) throw new Error(`ファイルがありません：${fileURLToPath(url)}`);
    await this.#showAndWait();
    const wc = this.#ensureView().webContents;
    this.#console = [];
    await wc.loadURL(url).catch((err: Error) => {
      // 読み込みの途中で別のページへ移った場合（リダイレクトなど）は失敗にしない
      if (!/ERR_ABORTED/.test(err.message)) throw new Error(`開けませんでした：${err.message}`);
    });
    return this.state();
  }

  #wc() {
    const wc = this.#view?.webContents;
    if (!wc || !wc.getURL()) throw new Error('ブラウザペインで何も開いていません。先に preview_open で開いてください');
    return wc;
  }

  /** 画面の画像。座標は CSS の px（クリックにそのまま使える）。長い辺は SHOT_MAX まで縮める */
  async screenshot(): Promise<PreviewShot> {
    await this.#showAndWait();
    const wc = this.#wc();
    const image = await wc.capturePage();
    const bounds = this.#bounds ?? { width: image.getSize().width, height: image.getSize().height };
    // まず CSS の px にそろえ、大きすぎれば縮める
    let width = bounds.width;
    let height = bounds.height;
    const edge = Math.max(width, height);
    if (edge > SHOT_MAX) {
      width = Math.round((width * SHOT_MAX) / edge);
      height = Math.round((height * SHOT_MAX) / edge);
    }
    const resized = image.resize({ width, height, quality: 'good' });
    return { mimeType: 'image/png', data: resized.toPNG().toString('base64'), width, height };
  }

  /** 画面の画像の座標（screenshot の px）を、ページの CSS の px に直す */
  #toPage(x: number, y: number): { x: number; y: number } {
    const b = this.#bounds;
    if (!b) return { x, y };
    const edge = Math.max(b.width, b.height);
    const scale = edge > SHOT_MAX ? edge / SHOT_MAX : 1;
    return { x: Math.round(x * scale), y: Math.round(y * scale) };
  }

  async click(params: { x?: number; y?: number; selector?: string }): Promise<string> {
    const wc = this.#wc();
    let point: { x: number; y: number };
    if (params.selector) {
      const found = (await wc.executeJavaScript(
        `(() => { const el = document.querySelector(${JSON.stringify(params.selector)});
          if (!el) return null; el.scrollIntoView({ block: 'center', inline: 'center' });
          const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`,
      )) as { x: number; y: number } | null;
      if (!found) throw new Error(`見つかりません：${params.selector}`);
      point = { x: Math.round(found.x), y: Math.round(found.y) };
    } else if (typeof params.x === 'number' && typeof params.y === 'number') {
      point = this.#toPage(params.x, params.y);
    } else {
      throw new Error('x と y か、selector を指定してください');
    }
    wc.focus();
    wc.sendInputEvent({ type: 'mouseMove', x: point.x, y: point.y });
    wc.sendInputEvent({ type: 'mouseDown', x: point.x, y: point.y, button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x: point.x, y: point.y, button: 'left', clickCount: 1 });
    return `(${point.x}, ${point.y}) をクリックしました`;
  }

  async type(params: { text: string; selector?: string; submit?: boolean }): Promise<string> {
    const wc = this.#wc();
    if (params.selector) {
      const ok = (await wc.executeJavaScript(
        `(() => { const el = document.querySelector(${JSON.stringify(params.selector)}); if (!el) return false; el.focus(); return true; })()`,
      )) as boolean;
      if (!ok) throw new Error(`見つかりません：${params.selector}`);
    }
    wc.focus();
    await wc.insertText(params.text);
    if (params.submit) this.#sendKey(wc, 'Enter');
    return '入力しました';
  }

  #sendKey(wc: Electron.WebContents, key: string): void {
    const keyCode = key.length === 1 ? key : key;
    wc.sendInputEvent({ type: 'keyDown', keyCode });
    if (key === 'Enter') wc.sendInputEvent({ type: 'char', keyCode: '\r' });
    wc.sendInputEvent({ type: 'keyUp', keyCode });
  }

  key(params: { key: string }): string {
    const wc = this.#wc();
    wc.focus();
    this.#sendKey(wc, params.key);
    return `${params.key} を押しました`;
  }

  scroll(params: { dy: number; x?: number; y?: number }): string {
    const wc = this.#wc();
    const b = this.#bounds;
    const at = typeof params.x === 'number' && typeof params.y === 'number' ? this.#toPage(params.x, params.y) : { x: Math.round((b?.width ?? 800) / 2), y: Math.round((b?.height ?? 600) / 2) };
    wc.sendInputEvent({ type: 'mouseWheel', x: at.x, y: at.y, deltaX: 0, deltaY: -params.dy });
    return 'スクロールしました';
  }

  async text(): Promise<string> {
    const wc = this.#wc();
    const text = (await wc.executeJavaScript('document.body ? document.body.innerText : ""')) as string;
    return text.length > 20_000 ? `${text.slice(0, 20_000)}\n…（以下略、${text.length}字）` : text;
  }

  consoleEntries(params: { errorsOnly?: boolean; clear?: boolean }): PreviewConsoleEntry[] {
    const list = params.errorsOnly ? this.#console.filter((e) => e.level === 'error' || e.level === 'warning') : [...this.#console];
    if (params.clear) this.#console = [];
    return list;
  }

  /** 書き込み（ペン）のために、いまの画面を data URL で返す */
  async captureDataUrl(): Promise<string> {
    const wc = this.#wc();
    return (await wc.capturePage()).toDataURL();
  }

  reload(): void {
    this.#view?.webContents.reload();
  }

  back(): void {
    const h = this.#view?.webContents.navigationHistory;
    if (h?.canGoBack()) h.goBack();
  }

  forward(): void {
    const h = this.#view?.webContents.navigationHistory;
    if (h?.canGoForward()) h.goForward();
  }

  /** MCP サーバーからの求めを受ける通り道を開く */
  async listen(runtimeDir: string): Promise<void> {
    const name = `iolite-preview-${process.pid}-${randomBytes(6).toString('hex')}`;
    this.#address = process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : path.join(runtimeDir, `${name}.sock`);
    if (process.platform !== 'win32') await rm(this.#address, { force: true });
    this.#server = createServer((socket) => {
      socket.setEncoding('utf8');
      let buffer = '';
      socket.on('data', (chunk: string) => {
        buffer += chunk;
        let newline: number;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          void this.#handle(line).then((res) => socket.write(`${JSON.stringify(res)}\n`));
        }
      });
      socket.on('error', () => undefined);
    });
    await new Promise<void>((resolve, reject) => {
      this.#server!.once('error', reject);
      this.#server!.listen(this.#address, () => resolve());
    });
  }

  close(): void {
    this.#server?.close();
  }

  /** ウィンドウが閉じたら、ペインも作り直す（Mac でウィンドウを開き直したとき） */
  reset(): void {
    this.#view = undefined;
    this.#bounds = undefined;
  }

  async #handle(line: string): Promise<{ id: number; ok: boolean; result?: unknown; error?: string }> {
    let req: PreviewRequest;
    try {
      req = JSON.parse(line) as PreviewRequest;
    } catch {
      return { id: 0, ok: false, error: '求めを読めませんでした' };
    }
    if (req.token !== this.#token) return { id: req.id ?? 0, ok: false, error: '合言葉が違います' };
    const p = req.params ?? {};
    const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
    try {
      const run: Record<PreviewMethod, () => unknown> = {
        open: () => this.open(str(p['target']) ?? ''),
        state: () => this.state(),
        screenshot: () => this.screenshot(),
        click: () => this.click({ x: num(p['x']), y: num(p['y']), selector: str(p['selector']) }),
        type: () => this.type({ text: str(p['text']) ?? '', selector: str(p['selector']), submit: p['submit'] === true }),
        key: () => this.key({ key: str(p['key']) ?? 'Enter' }),
        scroll: () => this.scroll({ dy: num(p['dy']) ?? 400, x: num(p['x']), y: num(p['y']) }),
        text: () => this.text(),
        console: () => this.consoleEntries({ errorsOnly: p['errorsOnly'] === true, clear: p['clear'] === true }),
        reload: () => {
          this.reload();
          return this.state();
        },
        back: () => {
          this.back();
          return this.state();
        },
      };
      const fn = run[req.method];
      if (!fn) return { id: req.id, ok: false, error: `知らない操作です：${String(req.method)}` };
      return { id: req.id, ok: true, result: await fn() };
    } catch (err) {
      return { id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
}
