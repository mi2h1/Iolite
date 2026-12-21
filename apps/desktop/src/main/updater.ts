/**
 * アプリ内の更新。非公開リポジトリの GitHub Releases から新しい版を落とし、終了するときに入れ替える。
 * - 認証は、その端末の gh のログインを借りる（`gh auth token`）。トークンは保存せず、api.github.com にだけ送る
 * - 落としたファイルは、GitHub が付ける SHA-256 と照らし合わせる
 * - Windows：NSIS のインストーラーを黙って動かす。Mac：zip を展開し、終わるのを待ってアプリを差し替える
 * - 開発版（パッケージしていないとき）は何もしない
 */
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { UpdateState } from '@iolite/ui';
import { app } from 'electron';
import { compareVersions, macReplaceScript, pickAsset, type ReleaseAsset, sha256FromDigest } from './update-logic.ts';

const REPO = 'mi2h1/Iolite';
const API = `https://api.github.com/repos/${REPO}`;
/** 起動してから最初に確かめるまで */
const FIRST_CHECK_MS = 15_000;
/** その後に確かめる間隔 */
const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;

function ghToken(): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('gh', ['auth', 'token'], { timeout: 15_000, windowsHide: true }, (err, stdout) => {
      const token = stdout.trim();
      if (err || !token) reject(new Error('gh にログインしていないため、更新を確かめられません（gh auth login）'));
      else resolve(token);
    });
  });
}

function headers(token: string, accept = 'application/vnd.github+json'): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: accept,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'Iolite-updater',
  };
}

async function sha256File(file: string): Promise<string> {
  return createHash('sha256')
    .update(await readFile(file))
    .digest('hex');
}

/** 準備できた更新 */
interface Staged {
  version: string;
  /** Windows はインストーラー、Mac は展開した Iolite.app */
  file: string;
}

export class Updater {
  #state: UpdateState = { state: 'idle' };
  #staged: Staged | undefined;
  #running: Promise<void> | undefined;
  readonly #onChange: (state: UpdateState) => void;
  readonly #dir = path.join(app.getPath('userData'), 'updates');
  /** 開発版（Iolite Dev）は更新しない（リリース版に置き換わってしまうため） */
  readonly #disabled: boolean;

  constructor(onChange: (state: UpdateState) => void, options: { disabled?: boolean } = {}) {
    this.#onChange = onChange;
    this.#disabled = !!options.disabled;
  }

  get state(): UpdateState {
    return this.#state;
  }

  #set(state: UpdateState): void {
    this.#state = state;
    this.#onChange(state);
  }

  /** 定期的に確かめ始める */
  start(): void {
    if (this.#disabled) {
      this.#set({ state: 'unavailable', message: '開発版は更新を確かめません（この PC でビルドし直します）' });
      return;
    }
    if (!app.isPackaged) {
      this.#set({ state: 'unavailable', message: '開発版では更新を確かめません' });
      return;
    }
    if (process.platform !== 'win32' && process.platform !== 'darwin') {
      this.#set({ state: 'unavailable', message: 'この OS では更新に対応していません' });
      return;
    }
    setTimeout(() => void this.check(), FIRST_CHECK_MS).unref();
    setInterval(() => void this.check(), CHECK_EVERY_MS).unref();
  }

  /** 新しい版を確かめ、あれば落として準備する（重ねて呼ばれたら、動いているものを待つ） */
  check(): Promise<void> {
    if (this.#state.state === 'unavailable') return Promise.resolve();
    if (this.#staged) return Promise.resolve();
    this.#running ??= this.#check().finally(() => {
      this.#running = undefined;
    });
    return this.#running;
  }

  async #check(): Promise<void> {
    this.#set({ state: 'checking' });
    try {
      const token = await ghToken();
      const res = await fetch(`${API}/releases/latest`, { headers: headers(token) });
      if (res.status === 404) {
        this.#set({ state: 'latest', version: app.getVersion(), checkedAt: new Date().toISOString() });
        return;
      }
      if (!res.ok) throw new Error(`GitHub から版を読めませんでした（${res.status}）`);
      const release = (await res.json()) as { tag_name?: unknown; assets?: unknown };
      const version = typeof release.tag_name === 'string' ? release.tag_name.replace(/^v/, '') : '';
      if (!version || compareVersions(version, app.getVersion()) <= 0) {
        this.#set({ state: 'latest', version: app.getVersion(), checkedAt: new Date().toISOString() });
        return;
      }
      const assets = Array.isArray(release.assets) ? (release.assets as ReleaseAsset[]) : [];
      const asset = pickAsset(assets, version, process.platform, process.arch);
      if (!asset) throw new Error(`v${version} に、この端末用のファイルがありません`);
      const file = await this.#download(token, asset, version);
      this.#staged = { version, file: process.platform === 'darwin' ? await this.#unzip(file, version) : file };
      this.#set({ state: 'ready', version });
    } catch (err) {
      this.#set({ state: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  }

  async #download(token: string, asset: ReleaseAsset, version: string): Promise<string> {
    await mkdir(this.#dir, { recursive: true });
    const target = path.join(this.#dir, asset.name);
    const expected = sha256FromDigest(asset.digest);
    // 前に落としたものが壊れていなければ使う
    if (existsSync(target) && expected && (await sha256File(target)) === expected) return target;

    // 非公開リポジトリのファイルは API から落とす（転送先へは認証を付けずに移る）
    const res = await fetch(`${API}/releases/assets/${asset.id}`, { headers: headers(token, 'application/octet-stream') });
    if (!res.ok || !res.body) throw new Error(`更新を落とせませんでした（${res.status}）`);
    const partial = `${target}.partial`;
    let received = 0;
    let lastPercent = -1;
    const body = Readable.fromWeb(res.body as import('node:stream/web').ReadableStream<Uint8Array>);
    body.on('data', (chunk: Buffer) => {
      received += chunk.length;
      const percent = asset.size ? Math.floor((received / asset.size) * 100) : 0;
      if (percent !== lastPercent) {
        lastPercent = percent;
        this.#set({ state: 'downloading', version, percent });
      }
    });
    await pipeline(body, createWriteStream(partial));
    if (expected && (await sha256File(partial)) !== expected) {
      await rm(partial, { force: true });
      throw new Error('落とした更新が壊れています（SHA-256 が一致しません）');
    }
    await rename(partial, target);
    return target;
  }

  /** Mac：zip を展開して Iolite.app の場所を返す */
  async #unzip(zip: string, version: string): Promise<string> {
    const dir = path.join(this.#dir, `mac-${version}`);
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    await new Promise<void>((resolve, reject) => {
      execFile('ditto', ['-x', '-k', zip, dir], (err) => (err ? reject(new Error(`更新を展開できませんでした：${err.message}`)) : resolve()));
    });
    const appName = (await readdir(dir)).find((f) => f.endsWith('.app'));
    if (!appName) throw new Error('更新の中に Iolite.app がありません');
    return path.join(dir, appName);
  }

  /** 準備できた更新があるか */
  get hasStaged(): boolean {
    return this.#staged !== undefined;
  }

  /**
   * 準備できた更新を当てる。アプリが終わったあとに入れ替わるよう、別のプロセスで動かす。
   * 終了の処理（保存とロックの手放し）が終わってから呼ぶこと
   */
  applyStaged(relaunch: boolean): void {
    const staged = this.#staged;
    if (!staged) return;
    this.#staged = undefined;
    if (process.platform === 'win32') {
      // --updated：更新として入れる。/S：黙って入れる。--force-run：入れ終わったら起動する
      const args = ['--updated', '/S', ...(relaunch ? ['--force-run'] : [])];
      spawn(staged.file, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      return;
    }
    // Mac：…/Iolite.app/Contents/MacOS/Iolite から Iolite.app の場所を求める
    const current = path.resolve(app.getPath('exe'), '..', '..', '..');
    if (!current.endsWith('.app')) return;
    const script = macReplaceScript(process.pid, staged.file, current, relaunch);
    spawn('/bin/sh', ['-c', script], { detached: true, stdio: 'ignore' }).unref();
  }
}
