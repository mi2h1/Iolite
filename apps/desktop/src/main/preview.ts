/**
 * ブラウザペイン：右のパネルに重ねる、アプリの中のブラウザ。タブごとに WebContentsView を1つ持つ。
 * - 開けるのは、この PC の開発サーバー（localhost・127.0.0.1・[::1]）と、決まったフォルダの中のファイルだけ。
 *   それ以外のサイトは、ふだん使っているブラウザで開く
 * - 中のページは Iolite から切り離す（preload なし・sandbox・Node なし・専用のセッション）
 * - Claude は MCP サーバー iolite の道具から、開く・タブ・画面を見る・構造を読む・探す・クリック・入力・値を入れる・
 *   スクロール・待つ・文字・コンソール・通信・JavaScript・画面の大きさを使う
 * - Claude が使っても、右のパネルは勝手に開かない。閉じている間は隠したまま動かす（作者がパネルを開くと見える）
 */
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  ColorScheme,
  PreviewConsoleEntry,
  PreviewMethod,
  PreviewNetworkEntry,
  PreviewPaneState,
  PreviewRequest,
  PreviewShot,
  PreviewState,
  PreviewTab,
  ViewportPreset,
} from '@iolite/mcp-iolite/preview-protocol';
import { BaseWindow, type BrowserWindow, type NativeImage, session, shell, WebContentsView } from 'electron';
import { formInputScript, locateScript, parseKeyCombo, readPageScript, scrollToScript } from './preview-scripts.ts';
import { isAllowedPreviewUrl, toPreviewUrl } from './preview-url.ts';

/** スクリーンショットの長い辺の上限（Claude に渡す画像の大きさを抑える） */
const SHOT_MAX = 1568;
const CONSOLE_MAX = 300;
const NETWORK_MAX = 300;

/** 画面の大きさの決まった形（desktop はペインの大きさそのまま） */
const PRESETS: Record<Exclude<ViewportPreset, 'desktop'>, { width: number; height: number }> = {
  tablet: { width: 768, height: 1024 },
  mobile: { width: 390, height: 844 },
};

/** パネルを閉じたまま動かすときの、ページの大きさ */
const HIDDEN_AREA = { x: 0, y: 0, width: 1280, height: 800 };

/** Claude が最後に使ってからこの時間がたったら、隠れているページの描画を休ませる */
const IDLE_MS = 5 * 60_000;

type Rect = { x: number; y: number; width: number; height: number };
type Modifier = 'control' | 'shift' | 'alt' | 'meta';

interface Tab {
  id: string;
  view: WebContentsView;
  /** いま入っているウィンドウ */
  host: BaseWindow;
  console: PreviewConsoleEntry[];
  network: Map<string, PreviewNetworkEntry>;
  debuggerReady: boolean;
}

export interface BrowserPaneOptions {
  /** ファイルを開いてよいフォルダ（そのときどきで変わるので、関数で受け取る） */
  allowedRoots(): string[];
  /** 相対の場所を解決する基準 */
  baseDir(): string | undefined;
  /** 画面にペインを出す（右のパネルのブラウザのタブを開く） */
  show(): void;
  /** ペインの様子が変わった（タブ・アドレスの欄などに出す） */
  onState(state: PreviewPaneState): void;
}

type Target = { ref?: string; selector?: string; x?: number; y?: number };

export class BrowserPane {
  readonly #win: () => BrowserWindow | undefined;
  readonly #opts: BrowserPaneOptions;
  readonly #tabs = new Map<string, Tab>();
  #order: string[] = [];
  #active: string | undefined;
  #seq = 0;
  /** ペインの場所（ウィンドウの座標）。隠しているときは undefined */
  #bounds: Rect | undefined;
  #preset: ViewportPreset = 'desktop';
  #colorScheme: ColorScheme | undefined;
  /** 音を消しているか（全部のタブに効く） */
  #muted = false;
  #server: Server | undefined;
  #address = '';
  readonly #token = randomBytes(32).toString('hex');
  #boundsWaiters: (() => void)[] = [];
  /** Claude が使っている間、隠れていても描画を続けさせているタブ */
  #awake: Tab | undefined;
  #idleTimer: NodeJS.Timeout | undefined;
  /** パネルを閉じている間、使っているタブを預けておくウィンドウ（画面には出さない） */
  #hiddenWin: BaseWindow | undefined;

  /** win：ペインを重ねるウィンドウ（ウィンドウより先に作るので、あとから受け取る） */
  constructor(win: () => BrowserWindow | undefined, options: BrowserPaneOptions) {
    this.#win = win;
    this.#opts = options;
  }

  /** MCP サーバーに渡す環境変数（通り道と合言葉） */
  get env(): Record<string, string> {
    return { IOLITE_PREVIEW_SOCKET: this.#address, IOLITE_PREVIEW_TOKEN: this.#token };
  }

  // ---- タブ ----

  #newTab(): Tab {
    const win = this.#win();
    if (!win) throw new Error('ウィンドウがまだありません');
    const ses = session.fromPartition('persist:iolite-preview');
    // カメラ・マイク・通知などは許可しない
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    const view = new WebContentsView({
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, session: ses },
    });
    const id = `tab-${++this.#seq}`;
    const tab: Tab = { id, view, host: win, console: [], network: new Map(), debuggerReady: false };
    const wc = view.webContents;
    wc.setAudioMuted(this.#muted);
    wc.setWindowOpenHandler(({ url }) => {
      // 新しいウィンドウは、開ける場所なら新しいタブで、そうでなければふだんのブラウザで開く
      if (isAllowedPreviewUrl(url, this.#opts.allowedRoots())) {
        setImmediate(() => void this.open(url, { newTab: true }).catch(() => undefined));
      } else if (/^https?:/i.test(url)) {
        void shell.openExternal(url);
      }
      return { action: 'deny' };
    });
    const guard = (e: Electron.Event, url: string) => {
      if (isAllowedPreviewUrl(url, this.#opts.allowedRoots())) return;
      e.preventDefault();
      if (/^https?:/i.test(url)) void shell.openExternal(url);
    };
    wc.on('will-navigate', guard);
    // will-redirect は、ページに埋め込んだ iframe の中の転送でも発生する。止めるのはページ本体の移動だけ
    wc.on('will-redirect', (e) => {
      if (e.isMainFrame) guard(e, e.url);
    });
    wc.on('console-message', (event) => {
      const level =
        event.level === 'warning' ? 'warning' : event.level === 'error' ? 'error' : event.level === 'info' ? 'info' : 'log';
      tab.console.push({ level, text: event.message.slice(0, 2000), source: event.sourceId, line: event.lineNumber });
      if (tab.console.length > CONSOLE_MAX) tab.console.splice(0, tab.console.length - CONSOLE_MAX);
    });
    const emit = () => {
      this.#layout();
      this.#emit();
    };
    wc.on('did-start-loading', emit);
    wc.on('did-stop-loading', emit);
    wc.on('did-navigate', emit);
    wc.on('did-navigate-in-page', emit);
    wc.on('page-title-updated', emit);
    this.#attachDebugger(tab);
    win.contentView.addChildView(view);
    view.setVisible(false);
    this.#tabs.set(id, tab);
    this.#order.push(id);
    return tab;
  }

  /** 通信の記録・ダーク／ライトのために、ページを調べる口（DevTools Protocol）につなぐ */
  #attachDebugger(tab: Tab): void {
    const dbg = tab.view.webContents.debugger;
    try {
      dbg.attach('1.3');
    } catch {
      return;
    }
    tab.debuggerReady = true;
    void dbg.sendCommand('Network.enable').catch(() => undefined);
    if (this.#colorScheme) void this.#applyColorScheme(tab);
    dbg.on('message', (_e, method, params: Record<string, unknown>) => {
      const reqId = String(params['requestId'] ?? '');
      if (method === 'Network.requestWillBeSent') {
        const req = params['request'] as { method?: string; url?: string } | undefined;
        tab.network.set(reqId, { method: req?.method ?? 'GET', url: req?.url ?? '', type: String(params['type'] ?? '') });
        if (tab.network.size > NETWORK_MAX) {
          const oldest = tab.network.keys().next().value;
          if (oldest !== undefined) tab.network.delete(oldest);
        }
      } else if (method === 'Network.responseReceived') {
        const entry = tab.network.get(reqId);
        const res = params['response'] as { status?: number } | undefined;
        if (entry) entry.status = res?.status;
      } else if (method === 'Network.loadingFailed') {
        const entry = tab.network.get(reqId);
        if (entry) entry.failed = String(params['errorText'] ?? '失敗');
      }
    });
    dbg.on('detach', () => {
      tab.debuggerReady = false;
    });
  }

  #activeTab(): Tab {
    const tab = this.#active ? this.#tabs.get(this.#active) : undefined;
    if (!tab) throw new Error('ブラウザペインで何も開いていません。先に preview_open で開いてください');
    return tab;
  }

  #wc() {
    const wc = this.#activeTab().view.webContents;
    if (!wc.getURL()) throw new Error('ブラウザペインで何も開いていません。先に preview_open で開いてください');
    return wc;
  }

  selectTab(id: string): void {
    if (!this.#tabs.has(id)) throw new Error(`タブが見つかりません：${id}`);
    this.#active = id;
    this.#layout();
    this.#emit();
  }

  closeTab(id: string): void {
    const tab = this.#tabs.get(id);
    if (!tab) return;
    if (this.#awake === tab) this.#awake = undefined;
    if (!tab.host.isDestroyed()) tab.host.contentView.removeChildView(tab.view);
    tab.view.webContents.close();
    this.#tabs.delete(id);
    const index = this.#order.indexOf(id);
    this.#order = this.#order.filter((t) => t !== id);
    if (this.#active === id) this.#active = this.#order[Math.min(index, this.#order.length - 1)];
    this.#layout();
    this.#emit();
  }

  /** 新しいタブ（url があれば開く） */
  async newTab(url?: string): Promise<PreviewPaneState> {
    if (url) {
      await this.open(url, { newTab: true });
    } else {
      const tab = this.#newTab();
      this.#active = tab.id;
      this.#layout();
      this.#emit();
    }
    return this.paneState();
  }

  // ---- 様子 ----

  #tabState(tab: Tab): PreviewState {
    const wc = tab.view.webContents;
    return {
      url: wc.getURL(),
      title: wc.getTitle(),
      loading: wc.isLoading(),
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
    };
  }

  state(): PreviewState {
    const tab = this.#active ? this.#tabs.get(this.#active) : undefined;
    return tab ? this.#tabState(tab) : { url: '', title: '', loading: false, canGoBack: false, canGoForward: false };
  }

  paneState(): PreviewPaneState {
    const tabs: PreviewTab[] = this.#order.map((id) => {
      const s = this.#tabState(this.#tabs.get(id)!);
      return { id, title: s.title, url: s.url, loading: s.loading, active: id === this.#active };
    });
    const active = this.#active ? this.#tabs.get(this.#active) : undefined;
    return {
      tabs,
      ...(active ? { active: { id: active.id, ...this.#tabState(active) } } : {}),
      preset: this.#preset,
      muted: this.#muted,
      ...(this.#colorScheme ? { colorScheme: this.#colorScheme } : {}),
    };
  }

  /** 音を消す・戻す（開いているタブと、これから開くタブのすべて） */
  setMuted(muted: boolean): PreviewPaneState {
    this.#muted = muted;
    for (const tab of this.#tabs.values()) tab.view.webContents.setAudioMuted(muted);
    this.#emit();
    return this.paneState();
  }

  #emit(): void {
    this.#opts.onState(this.paneState());
  }

  // ---- 置き場所 ----

  /** 画面のどこに出すか（右のパネルの中の場所）。null で隠す */
  setBounds(bounds: Rect | null): void {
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
    this.#layout();
    if (this.#bounds) for (const w of this.#boundsWaiters.splice(0)) w();
  }

  /** ページの大きさ（見えていなければ、隠したまま動かすときの大きさ） */
  get #area(): Rect {
    return this.#bounds ?? HIDDEN_AREA;
  }

  /** いまのタブだけを見せ、画面の大きさの決まった形を当てる */
  #layout(): void {
    const win = this.#win();
    if (!win) return;
    for (const [id, tab] of this.#tabs) {
      if (!this.#bounds && id === this.#active && tab === this.#awake) {
        // パネルは閉じているが、Claude が使っている。本体の中で隠すと大きさが決まらず、最小化すると撮影もできないので、
        // 画面に出さないウィンドウの中で動かす
        this.#place(tab, this.#hidden());
        tab.view.setBounds(HIDDEN_AREA);
        tab.view.setVisible(true);
        // まだ何も開いていないタブに当てると、Electron ごと落ちる（開いたあとの emit で当たる）
        if (tab.view.webContents.getURL()) this.#applyPreset(tab);
        continue;
      }
      // 何も開いていないタブは隠す（画面側の「開けるもの」の案内が見えるように）
      if (!this.#bounds || id !== this.#active || !tab.view.webContents.getURL()) {
        tab.view.setVisible(false);
        continue;
      }
      this.#place(tab, win);
      tab.view.setBounds(this.#bounds);
      tab.view.setVisible(true);
      this.#applyPreset(tab);
    }
  }

  /** タブを、そのウィンドウの中に移す */
  #place(tab: Tab, win: BaseWindow): void {
    if (tab.host === win) return;
    win.contentView.addChildView(tab.view);
    tab.host = win;
  }

  #hidden(): BaseWindow {
    this.#hiddenWin ??= new BaseWindow({
      show: false,
      width: HIDDEN_AREA.width,
      height: HIDDEN_AREA.height,
      useContentSize: true,
      frame: false,
      skipTaskbar: true,
      focusable: false,
    });
    return this.#hiddenWin;
  }

  #applyPreset(tab: Tab): void {
    const wc = tab.view.webContents;
    const area = this.#area;
    if (this.#preset === 'desktop') {
      wc.disableDeviceEmulation();
      return;
    }
    const p = PRESETS[this.#preset];
    // ペインに収まるように縮めて、真ん中に出す
    const scale = Math.min(1, area.width / p.width, area.height / p.height);
    wc.enableDeviceEmulation({
      screenPosition: 'mobile',
      screenSize: { width: p.width, height: p.height },
      viewPosition: {
        x: Math.max(0, Math.round((area.width - p.width * scale) / 2)),
        y: Math.max(0, Math.round((area.height - p.height * scale) / 2)),
      },
      deviceScaleFactor: 0,
      viewSize: { width: p.width, height: p.height },
      scale,
    });
  }

  async #applyColorScheme(tab: Tab): Promise<void> {
    if (!tab.debuggerReady) return;
    await tab.view.webContents.debugger
      .sendCommand('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-color-scheme', value: this.#colorScheme ?? '' }],
      })
      .catch(() => undefined);
  }

  /** 画面の大きさ（デスクトップ・タブレット・スマホ）と、ダーク／ライト */
  async resize(params: { preset?: ViewportPreset; colorScheme?: ColorScheme | 'auto' }): Promise<PreviewPaneState> {
    if (params.preset) this.#preset = params.preset;
    if (params.colorScheme) this.#colorScheme = params.colorScheme === 'auto' ? undefined : params.colorScheme;
    for (const tab of this.#tabs.values()) await this.#applyColorScheme(tab);
    this.#layout();
    this.#emit();
    return this.paneState();
  }

  /**
   * Claude が使う：いまのタブを、隠れていても描画・撮影・入力ができるようにする。
   * ページには選ばれているように見せるので、作者のキー入力の行き先は変えない
   */
  async #wake(): Promise<void> {
    clearTimeout(this.#idleTimer);
    this.#idleTimer = setTimeout(() => this.#rest(), IDLE_MS);
    this.#idleTimer.unref();
    const tab = this.#active ? this.#tabs.get(this.#active) : undefined;
    if (!tab || tab === this.#awake) return;
    this.#rest();
    this.#awake = tab;
    const wc = tab.view.webContents;
    wc.setBackgroundThrottling(false);
    // まだ何も開いていないタブは、開くまで返事が来ないので待たない
    const focused = this.#emulateFocus(tab, true);
    if (wc.getURL()) await focused;
    this.#layout();
  }

  /** 隠れているページの描画を休ませる */
  #rest(): void {
    const tab = this.#awake;
    this.#awake = undefined;
    if (!tab || tab.view.webContents.isDestroyed()) return;
    if (!this.#bounds) tab.view.setVisible(false);
    tab.view.webContents.setBackgroundThrottling(true);
    void this.#emulateFocus(tab, false);
  }

  async #emulateFocus(tab: Tab, enabled: boolean): Promise<void> {
    if (!tab.debuggerReady) return;
    await tab.view.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled }).catch(() => undefined);
  }

  /** ペインを画面に出して、場所が決まるまで待つ */
  async #showAndWait(): Promise<void> {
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

  // ---- 開く・移動 ----

  /** 開く。newTab なら新しいタブで。reveal なら右のパネルも開く（作者が開いたとき。Claude が開いたときは開かない） */
  async open(target: string, options: { newTab?: boolean; reveal?: boolean } = {}): Promise<PreviewState> {
    const url = toPreviewUrl(target, this.#opts.baseDir());
    if (!isAllowedPreviewUrl(url, this.#opts.allowedRoots())) {
      if (/^https?:/i.test(url)) {
        void shell.openExternal(url);
        throw new Error(
          `${url} はアプリの中では開けないため、ふだんのブラウザで開きました（開けるのは localhost と作業フォルダの中のファイル）`,
        );
      }
      throw new Error(`開けない場所です：${url}（開けるのは localhost と作業フォルダの中のファイル）`);
    }
    if (url.startsWith('file:') && !existsSync(fileURLToPath(url))) throw new Error(`ファイルがありません：${fileURLToPath(url)}`);
    if (options.reveal) await this.#showAndWait();
    let tab = !options.newTab && this.#active ? this.#tabs.get(this.#active) : undefined;
    tab ??= this.#newTab();
    this.#active = tab.id;
    if (!options.reveal) await this.#wake();
    this.#layout();
    tab.console = [];
    tab.network.clear();
    this.#emit();
    await tab.view.webContents.loadURL(url).catch((err: Error) => {
      // 読み込みの途中で別のページへ移った場合（リダイレクトなど）は失敗にしない
      if (!/ERR_ABORTED/.test(err.message)) throw new Error(`開けませんでした：${err.message}`, { cause: err });
    });
    return this.#tabState(tab);
  }

  reload(): void {
    if (this.#active) this.#tabs.get(this.#active)?.view.webContents.reload();
  }

  back(): void {
    const h = this.#active ? this.#tabs.get(this.#active)?.view.webContents.navigationHistory : undefined;
    if (h?.canGoBack()) h.goBack();
  }

  forward(): void {
    const h = this.#active ? this.#tabs.get(this.#active)?.view.webContents.navigationHistory : undefined;
    if (h?.canGoForward()) h.goForward();
  }

  /** 作者が使う開発者ツール（別のウィンドウで開く） */
  openDevTools(): void {
    const wc = this.#active ? this.#tabs.get(this.#active)?.view.webContents : undefined;
    wc?.openDevTools({ mode: 'detach' });
  }

  // ---- 見る ----

  /** 全体のスクリーンショットの px 1つが、ページの CSS の px いくつにあたるか */
  #shotScale(): number {
    const b = this.#area;
    const edge = Math.max(b.width, b.height);
    return edge > SHOT_MAX ? edge / SHOT_MAX : 1;
  }

  /**
   * 画面の画像。全体の座標はこの画像の px（クリックにそのまま使える）。
   * region（全体の画像の px）を渡すとその部分を細かく、scale（0.1〜1）を渡すと縮めて返す
   */
  async screenshot(params: { scale?: number; region?: [number, number, number, number] } = {}): Promise<PreviewShot> {
    const wc = this.#wc();
    const b = this.#area;
    const base = this.#shotScale();
    let rect: Electron.Rectangle | undefined;
    if (params.region) {
      const [x0, y0, x1, y1] = params.region.map((v) => v * base) as [number, number, number, number];
      rect = {
        x: Math.round(Math.min(x0, x1)),
        y: Math.round(Math.min(y0, y1)),
        width: Math.max(1, Math.round(Math.abs(x1 - x0))),
        height: Math.max(1, Math.round(Math.abs(y1 - y0))),
      };
    }
    const image = await this.#capture(wc, rect);
    const scale = Math.min(1, Math.max(0.1, params.scale ?? 1));
    // 全体は SHOT_MAX まで縮める。部分（拡大）は細かく見えるよう、CSS の px のまま返す
    const width = Math.max(1, Math.round((rect ? rect.width : b.width / base) * scale));
    const height = Math.max(1, Math.round((rect ? rect.height : b.height / base) * scale));
    const resized = image.resize({ width, height, quality: 'good' });
    const note =
      rect || scale !== 1 ? 'この画像の座標はクリックには使えません（全体の preview_screenshot の座標を使ってください）' : undefined;
    return { mimeType: 'image/png', data: resized.toPNG().toString('base64'), width, height, ...(note ? { note } : {}) };
  }

  /** いまの画面を撮る。直前の変化が描かれるのを待ち、まだ1枚も描かれていなければ描かれるまで試す */
  async #capture(wc: Electron.WebContents, rect?: Electron.Rectangle): Promise<NativeImage> {
    const painted = wc.executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
    await Promise.race([painted.catch(() => undefined), new Promise((r) => setTimeout(r, 1000))]);
    const end = Date.now() + 5000;
    for (;;) {
      const image = await wc.capturePage(rect).catch(() => undefined);
      if (image && !image.isEmpty()) return image;
      if (Date.now() > end) throw new Error('画面を撮れませんでした。もう一度試してください');
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  async readPage(params: { filter?: 'interactive' | 'all'; maxChars?: number }): Promise<string> {
    return (await this.#wc().executeJavaScript(
      readPageScript({ filter: params.filter ?? 'all', maxChars: params.maxChars ?? 30_000 }),
    )) as string;
  }

  async find(params: { query: string }): Promise<string> {
    return (await this.#wc().executeJavaScript(readPageScript({ filter: 'all', query: params.query, maxChars: 8000 }))) as string;
  }

  async text(): Promise<string> {
    const text = (await this.#wc().executeJavaScript('document.body ? document.body.innerText : ""')) as string;
    return text.length > 20_000 ? `${text.slice(0, 20_000)}\n…（以下略、${text.length}字）` : text;
  }

  consoleEntries(params: { errorsOnly?: boolean; clear?: boolean; pattern?: string; limit?: number }): PreviewConsoleEntry[] {
    const tab = this.#activeTab();
    let list = params.errorsOnly ? tab.console.filter((e) => e.level === 'error' || e.level === 'warning') : [...tab.console];
    if (params.pattern) list = list.filter((e) => e.text.includes(params.pattern!));
    if (params.clear) tab.console = [];
    return list.slice(-(params.limit ?? 100));
  }

  networkEntries(params: { urlPattern?: string; limit?: number; clear?: boolean }): PreviewNetworkEntry[] {
    const tab = this.#activeTab();
    let list = [...tab.network.values()];
    if (params.urlPattern) list = list.filter((e) => e.url.includes(params.urlPattern!));
    if (params.clear) tab.network.clear();
    return list.slice(-(params.limit ?? 100));
  }

  async evaluate(params: { code: string }): Promise<string> {
    const result: unknown = await this.#wc().executeJavaScript(params.code, true);
    let text: string;
    try {
      text = typeof result === 'string' ? result : (JSON.stringify(result, null, 2) ?? String(result));
    } catch {
      text = String(result);
    }
    return text.length > 20_000 ? `${text.slice(0, 20_000)}\n…（以下略）` : text;
  }

  // ---- 触る ----

  /** 入力を受けられるようにする。選ばれているように見せているあいだは、作者のキー入力の行き先を奪わない */
  #focus(): void {
    const tab = this.#activeTab();
    if (tab !== this.#awake || !tab.debuggerReady) tab.view.webContents.focus();
  }

  /** 指したもの（ref・セレクタ・スクリーンショットの座標）の、ページの CSS の px */
  async #point(target: Target): Promise<{ x: number; y: number }> {
    if (target.ref || target.selector) {
      const found = (await this.#wc().executeJavaScript(locateScript(target))) as { x: number; y: number } | null;
      if (!found) throw new Error(`見つかりません：${target.ref ?? target.selector}`);
      return { x: Math.round(found.x), y: Math.round(found.y) };
    }
    if (typeof target.x === 'number' && typeof target.y === 'number') {
      const s = this.#shotScale();
      return { x: Math.round(target.x * s), y: Math.round(target.y * s) };
    }
    throw new Error('ref・selector・x と y のどれかで指してください');
  }

  async click(params: Target & { button?: 'left' | 'right' | 'middle'; clicks?: number; modifiers?: string }): Promise<string> {
    const wc = this.#wc();
    const p = await this.#point(params);
    const button = params.button ?? 'left';
    const clicks = Math.min(3, Math.max(1, params.clicks ?? 1));
    const modifiers: Modifier[] = params.modifiers ? parseKeyCombo(`${params.modifiers}+x`).modifiers : [];
    this.#focus();
    wc.sendInputEvent({ type: 'mouseMove', x: p.x, y: p.y, modifiers });
    for (let i = 1; i <= clicks; i++) {
      wc.sendInputEvent({ type: 'mouseDown', x: p.x, y: p.y, button, clickCount: i, modifiers });
      wc.sendInputEvent({ type: 'mouseUp', x: p.x, y: p.y, button, clickCount: i, modifiers });
    }
    const kind = button === 'right' ? '右' : button === 'middle' ? '中' : '';
    return `(${p.x}, ${p.y}) を${kind}クリックしました${clicks > 1 ? `（${clicks}回）` : ''}`;
  }

  async hover(params: Target): Promise<string> {
    const p = await this.#point(params);
    this.#wc().sendInputEvent({ type: 'mouseMove', x: p.x, y: p.y });
    return `(${p.x}, ${p.y}) にマウスを乗せました`;
  }

  async drag(params: { from: Target; to: Target }): Promise<string> {
    const wc = this.#wc();
    const a = await this.#point(params.from);
    const b = await this.#point(params.to);
    this.#focus();
    wc.sendInputEvent({ type: 'mouseMove', x: a.x, y: a.y });
    wc.sendInputEvent({ type: 'mouseDown', x: a.x, y: a.y, button: 'left', clickCount: 1 });
    const steps = 10;
    for (let i = 1; i <= steps; i++) {
      const x = Math.round(a.x + ((b.x - a.x) * i) / steps);
      const y = Math.round(a.y + ((b.y - a.y) * i) / steps);
      wc.sendInputEvent({ type: 'mouseMove', x, y, button: 'left' });
    }
    wc.sendInputEvent({ type: 'mouseUp', x: b.x, y: b.y, button: 'left', clickCount: 1 });
    return `(${a.x}, ${a.y}) から (${b.x}, ${b.y}) へドラッグしました`;
  }

  async type(params: { text: string; ref?: string; selector?: string; submit?: boolean }): Promise<string> {
    const wc = this.#wc();
    if (params.ref || params.selector) {
      const target = params.ref ? `[data-iolite-ref="${params.ref}"]` : params.selector!;
      const ok = (await wc.executeJavaScript(
        `(() => { const el = document.querySelector(${JSON.stringify(target)}); if (!el) return false; el.focus(); return true; })()`,
      )) as boolean;
      if (!ok) throw new Error(`見つかりません：${params.ref ?? params.selector}`);
    }
    this.#focus();
    await wc.insertText(params.text);
    if (params.submit) this.#sendKey('Enter', []);
    return '入力しました';
  }

  #sendKey(key: string, modifiers: Modifier[]): void {
    const wc = this.#wc();
    wc.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers });
    if (key === 'Enter' && modifiers.length === 0) wc.sendInputEvent({ type: 'char', keyCode: '\r' });
    else if (key.length === 1 && modifiers.every((m) => m === 'shift')) wc.sendInputEvent({ type: 'char', keyCode: key, modifiers });
    wc.sendInputEvent({ type: 'keyUp', keyCode: key, modifiers });
  }

  /** キーを押す。"ctrl+a" のような組み合わせや、空白で区切った複数のキー。repeat でくり返す */
  key(params: { keys: string; repeat?: number }): string {
    this.#focus();
    const repeat = Math.min(100, Math.max(1, params.repeat ?? 1));
    for (let i = 0; i < repeat; i++) {
      for (const combo of params.keys.split(/\s+/).filter(Boolean)) {
        const { key, modifiers } = parseKeyCombo(combo);
        this.#sendKey(key, modifiers);
      }
    }
    return `${params.keys} を押しました${repeat > 1 ? `（${repeat}回）` : ''}`;
  }

  async formInput(params: { ref?: string; selector?: string; value: string | number | boolean }): Promise<string> {
    if (!params.ref && !params.selector) throw new Error('ref か selector で指してください');
    return (await this.#wc().executeJavaScript(formInputScript(params, params.value))) as string;
  }

  async scroll(params: { dy?: number; dx?: number; x?: number; y?: number; ref?: string; selector?: string }): Promise<string> {
    const wc = this.#wc();
    if ((params.ref || params.selector) && params.dy === undefined && params.dx === undefined) {
      const ok = (await wc.executeJavaScript(scrollToScript(params))) as boolean;
      if (!ok) throw new Error(`見つかりません：${params.ref ?? params.selector}`);
      return '要素が見える所までスクロールしました';
    }
    const b = this.#area;
    const at =
      typeof params.x === 'number' && typeof params.y === 'number'
        ? await this.#point({ x: params.x, y: params.y })
        : { x: Math.round(b.width / 2), y: Math.round(b.height / 2) };
    wc.sendInputEvent({
      type: 'mouseWheel',
      x: at.x,
      y: at.y,
      deltaX: -(params.dx ?? 0),
      deltaY: -(params.dy ?? 400),
      // なめらかに動かさず、一度に動かす（直後に撮っても、途中の画面にならないように）
      hasPreciseScrollingDeltas: true,
    });
    return 'スクロールしました';
  }

  /** 待つ：秒数だけ、または文字が出る・消える・URL が変わるまで（最長 30 秒） */
  async wait(params: { seconds?: number; untilText?: string; untilTextGone?: string; untilUrl?: string }): Promise<string> {
    const waiting = !!(params.untilText || params.untilTextGone || params.untilUrl);
    const limit = Math.min(30, Math.max(0, params.seconds ?? (waiting ? 30 : 1)));
    const end = Date.now() + limit * 1000;
    const check = async () => {
      const wc = this.#wc();
      if (params.untilUrl && wc.getURL().includes(params.untilUrl)) return true;
      if (params.untilText || params.untilTextGone) {
        const text = (await wc.executeJavaScript('document.body ? document.body.innerText : ""')) as string;
        if (params.untilText && text.includes(params.untilText)) return true;
        if (params.untilTextGone && !text.includes(params.untilTextGone)) return true;
      }
      return false;
    };
    while (Date.now() < end) {
      if (waiting && (await check())) return '条件を満たしました';
      await new Promise((r) => setTimeout(r, 250));
    }
    if (waiting) throw new Error(`${limit} 秒待っても条件を満たしませんでした`);
    return `${limit} 秒待ちました`;
  }

  /** 書き込み（ペン）のために、いまの画面を data URL で返す */
  async captureDataUrl(): Promise<string> {
    return (await this.#capture(this.#wc())).toDataURL();
  }

  // ---- 通り道 ----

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

  /** ウィンドウが閉じたら、タブも作り直す（Mac でウィンドウを開き直したとき） */
  reset(): void {
    clearTimeout(this.#idleTimer);
    this.#awake = undefined;
    for (const tab of this.#tabs.values()) {
      if (tab.host === this.#hiddenWin && !tab.view.webContents.isDestroyed()) tab.view.webContents.close();
    }
    if (this.#hiddenWin && !this.#hiddenWin.isDestroyed()) this.#hiddenWin.destroy();
    this.#hiddenWin = undefined;
    this.#tabs.clear();
    this.#order = [];
    this.#active = undefined;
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
    const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
    const target = (v: unknown): Target => {
      const o = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>;
      return { ref: str(o['ref']), selector: str(o['selector']), x: num(o['x']), y: num(o['y']) };
    };
    try {
      const run: Record<PreviewMethod, () => unknown> = {
        open: () => this.open(str(p['target']) ?? '', { newTab: p['newTab'] === true }),
        tabs: () => {
          const action = str(p['action']) ?? 'list';
          if (action === 'new') return this.newTab(str(p['url']));
          if (action === 'select') this.selectTab(str(p['tabId']) ?? '');
          if (action === 'close') this.closeTab(str(p['tabId']) ?? this.#active ?? '');
          return this.paneState();
        },
        state: () => this.paneState(),
        screenshot: () => {
          const r = p['region'];
          const region =
            Array.isArray(r) && r.length === 4 && r.every((v) => typeof v === 'number')
              ? (r as [number, number, number, number])
              : undefined;
          return this.screenshot({ scale: num(p['scale']), ...(region ? { region } : {}) });
        },
        readPage: () => this.readPage({ filter: p['filter'] === 'interactive' ? 'interactive' : 'all', maxChars: num(p['maxChars']) }),
        find: () => this.find({ query: str(p['query']) ?? '' }),
        click: () => {
          const button = p['button'] === 'right' || p['button'] === 'middle' ? p['button'] : 'left';
          return this.click({ ...target(p), button, clicks: num(p['clicks']), modifiers: str(p['modifiers']) });
        },
        hover: () => this.hover(target(p)),
        drag: () => this.drag({ from: target(p['from']), to: target(p['to']) }),
        type: () =>
          this.type({
            text: typeof p['text'] === 'string' ? p['text'] : '',
            ref: str(p['ref']),
            selector: str(p['selector']),
            submit: p['submit'] === true,
          }),
        key: () => this.key({ keys: str(p['keys']) ?? 'Enter', repeat: num(p['repeat']) }),
        formInput: () => {
          const v = p['value'];
          const value = typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? v : '';
          return this.formInput({ ref: str(p['ref']), selector: str(p['selector']), value });
        },
        scroll: () =>
          this.scroll({
            dy: num(p['dy']),
            dx: num(p['dx']),
            x: num(p['x']),
            y: num(p['y']),
            ref: str(p['ref']),
            selector: str(p['selector']),
          }),
        wait: () =>
          this.wait({
            seconds: num(p['seconds']),
            untilText: str(p['untilText']),
            untilTextGone: str(p['untilTextGone']),
            untilUrl: str(p['untilUrl']),
          }),
        text: () => this.text(),
        console: () =>
          this.consoleEntries({
            errorsOnly: p['errorsOnly'] === true,
            clear: p['clear'] === true,
            pattern: str(p['pattern']),
            limit: num(p['limit']),
          }),
        network: () => this.networkEntries({ urlPattern: str(p['urlPattern']), limit: num(p['limit']), clear: p['clear'] === true }),
        eval: () => this.evaluate({ code: str(p['code']) ?? 'undefined' }),
        resize: () => {
          const preset = p['preset'] === 'tablet' || p['preset'] === 'mobile' || p['preset'] === 'desktop' ? p['preset'] : undefined;
          const scheme =
            p['colorScheme'] === 'light' || p['colorScheme'] === 'dark' || p['colorScheme'] === 'auto' ? p['colorScheme'] : undefined;
          return this.resize({ preset, colorScheme: scheme });
        },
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
      await this.#wake();
      return { id: req.id, ok: true, result: await fn() };
    } catch (err) {
      return { id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
}
