import { describe, expect, it } from 'vitest';
import { compareCli, isNewerVersion, parseCliVersion } from './cli-update.ts';

describe('Claude Code CLI の版', () => {
  it('版を読み、数として比べる', () => {
    expect(parseCliVersion('2.1.353 (Claude Code)\n')).toBe('2.1.353');
    expect(parseCliVersion('?')).toBeUndefined();
    expect(isNewerVersion('2.1.1000', '2.1.999')).toBe(true);
    expect(isNewerVersion('2.1.353', '2.1.353')).toBe(false);
  });

  it('新しい版があるときだけ更新ありにする（確かめられないとき・手元のほうが新しいときは出さない）', () => {
    expect(compareCli('2.1.353', '2.1.354').available).toBe(true);
    expect(compareCli('2.1.355', '2.1.354').available).toBe(false);
    expect(compareCli('2.1.353', undefined).available).toBe(false);
    expect(compareCli(undefined, '2.1.354').available).toBe(false);
  });
});
