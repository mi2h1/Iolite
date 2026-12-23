import { describe, expect, it } from 'vitest';
import { assetNameFor, compareVersions, macReplaceScript, pickAsset, pickRelease, sha256FromDigest } from './update-logic.ts';

describe('アプリの更新の判断', () => {
  it('版を数として比べる（v の有無は問わない）', () => {
    expect(compareVersions('0.2.0', '0.1.9')).toBeGreaterThan(0);
    expect(compareVersions('v0.10.0', '0.9.0')).toBeGreaterThan(0);
    expect(compareVersions('0.1.0', '0.1.0')).toBe(0);
    expect(compareVersions('0.1.0', '0.1.1')).toBeLessThan(0);
  });

  it('端末に合うファイルを選ぶ', () => {
    const assets = [
      { id: 1, name: 'Iolite-0.2.0-win-x64.exe', size: 1 },
      { id: 2, name: 'Iolite-0.2.0-mac-x64.zip', size: 1 },
      { id: 3, name: 'Iolite-0.2.0-mac-arm64.zip', size: 1 },
      { id: 4, name: 'Iolite-0.2.0-mac-arm64.dmg', size: 1 },
    ];
    expect(pickAsset(assets, '0.2.0', 'win32', 'x64')?.id).toBe(1);
    expect(pickAsset(assets, '0.2.0', 'darwin', 'x64')?.id).toBe(2);
    expect(pickAsset(assets, '0.2.0', 'darwin', 'arm64')?.id).toBe(3);
    expect(assetNameFor('0.2.0', 'linux', 'x64')).toBeUndefined();
  });

  it('この端末用のファイルがある、いちばん新しい版を選ぶ', () => {
    const release = (version: string, files: string[], extra: object = {}) => ({
      tag_name: `v${version}`,
      draft: false,
      prerelease: false,
      assets: files.map((f, i) => ({ id: i + 1, name: `Iolite-${version}-${f}`, size: 1 })),
      ...extra,
    });
    const releases = [
      release('0.10.0', ['win-x64.exe'], { draft: true }),
      release('0.9.1', ['win-x64.exe']),
      release('0.9.0', ['win-x64.exe', 'mac-arm64.zip']),
      release('0.8.0', ['win-x64.exe', 'mac-arm64.zip']),
      { tag_name: 1 },
      null,
    ];
    expect(pickRelease(releases, '0.8.0', 'win32', 'x64')?.version).toBe('0.9.1');
    expect(pickRelease(releases, '0.8.0', 'darwin', 'arm64')?.version).toBe('0.9.0');
    // Windows 版だけ新しいときは、Mac では最新とみなす
    expect(pickRelease(releases, '0.9.0', 'darwin', 'arm64')).toBeUndefined();
    expect(pickRelease({ message: 'x' }, '0.8.0', 'win32', 'x64')).toBeUndefined();
  });

  it('SHA-256 は決まった形のときだけ使う', () => {
    expect(sha256FromDigest(`sha256:${'A'.repeat(64)}`)).toBe('a'.repeat(64));
    expect(sha256FromDigest('md5:abc')).toBeUndefined();
    expect(sha256FromDigest(null)).toBeUndefined();
  });

  it('Mac は終わるのを待ち、隣に写してから差し替える（場所の引用符も安全に）', () => {
    const script = macReplaceScript(42, "/tmp/new/Iolite.app", "/Applications/It's/Iolite.app", true);
    expect(script).toContain('while kill -0 42');
    expect(script.indexOf('ditto')).toBeLessThan(script.indexOf("rm -rf '/Applications/It'\\''s/Iolite.app'"));
    expect(script.endsWith("open '/Applications/It'\\''s/Iolite.app'")).toBe(true);
  });
});
