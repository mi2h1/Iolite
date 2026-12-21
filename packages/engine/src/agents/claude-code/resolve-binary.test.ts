import { describe, expect, it } from 'vitest';
import { resolveClaudeBinary } from './resolve-binary.ts';

const fsWith = (files: string[]) => (p: string) => files.includes(p);

describe('resolveClaudeBinary', () => {
  it('Windows：PATH 上の claude.exe（ネイティブ版）を優先する', () => {
    const found = resolveClaudeBinary({
      platform: 'win32',
      pathEnv: 'C:\\a;C:\\b',
      override: '',
      exists: fsWith(['C:\\b\\claude.exe']),
    });
    expect(found).toBe('C:\\b\\claude.exe');
  });

  it('Windows：npm 版は claude.cmd の隣の本体 claude.exe を返す', () => {
    const found = resolveClaudeBinary({
      platform: 'win32',
      pathEnv: 'C:\\npm',
      override: '',
      exists: fsWith([
        'C:\\npm\\claude.cmd',
        'C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe',
      ]),
    });
    expect(found).toBe('C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe');
  });

  it('Mac / Linux：PATH 上の claude を返す', () => {
    const found = resolveClaudeBinary({
      platform: 'darwin',
      pathEnv: '/usr/bin:/Users/me/.local/bin',
      override: '',
      exists: fsWith(['/Users/me/.local/bin/claude']),
    });
    expect(found).toBe('/Users/me/.local/bin/claude');
  });

  it('明示的な指定があればそれを使い、なければ undefined', () => {
    expect(resolveClaudeBinary({ override: '/x/claude', exists: fsWith(['/x/claude']) })).toBe('/x/claude');
    expect(resolveClaudeBinary({ override: '/x/claude', exists: fsWith([]) })).toBeUndefined();
    expect(resolveClaudeBinary({ platform: 'linux', pathEnv: '/usr/bin', override: '', exists: fsWith([]) })).toBeUndefined();
  });
});
