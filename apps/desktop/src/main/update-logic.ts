/**
 * アプリの更新の判断（Electron に依存しない部分）。版の比べ方と、Release から落とすファイルの選び方。
 */

/** Release のファイル（GitHub API の assets の必要な分だけ） */
export interface ReleaseAsset {
  id: number;
  name: string;
  size: number;
  /** GitHub が付ける SHA-256（"sha256:…"）。古い Release にはない */
  digest?: string | null;
}

/** "1.2.3" の形の版を比べる。a が新しければ正、同じなら 0 */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) =>
    v
      .replace(/^v/, '')
      .split(/[.+-]/)
      .slice(0, 3)
      .map((n) => Number.parseInt(n, 10) || 0);
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** この端末で使うファイルの名前（electron-builder.yml の artifactName と同じ形） */
export function assetNameFor(version: string, platform: NodeJS.Platform, arch: string): string | undefined {
  if (platform === 'win32') return `Iolite-${version}-win-x64.exe`;
  if (platform === 'darwin') return `Iolite-${version}-mac-${arch === 'arm64' ? 'arm64' : 'x64'}.zip`;
  return undefined;
}

export function pickAsset(
  assets: readonly ReleaseAsset[],
  version: string,
  platform: NodeJS.Platform,
  arch: string,
): ReleaseAsset | undefined {
  const name = assetNameFor(version, platform, arch);
  return name ? assets.find((a) => a.name === name) : undefined;
}

/** "sha256:abc…" から 16 進の値を取り出す（形が違えば undefined） */
export function sha256FromDigest(digest: string | null | undefined): string | undefined {
  const m = /^sha256:([0-9a-f]{64})$/i.exec(digest ?? '');
  return m?.[1]?.toLowerCase();
}

/** Mac：古いアプリが終わるのを待ってから入れ替えるシェルの手順 */
export function macReplaceScript(pid: number, newApp: string, oldApp: string, relaunch: boolean): string {
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  // 先に隣へ写してから差し替える（写すのに失敗しても、元のアプリは残る）
  const temp = `${oldApp}.updating`;
  return [
    `while kill -0 ${pid} 2>/dev/null; do sleep 0.5; done`,
    `rm -rf ${q(temp)}`,
    `ditto ${q(newApp)} ${q(temp)}`,
    `rm -rf ${q(oldApp)}`,
    `mv ${q(temp)} ${q(oldApp)}`,
    `rm -rf ${q(newApp)}`,
    ...(relaunch ? [`open ${q(oldApp)}`] : []),
  ].join(' && ');
}
