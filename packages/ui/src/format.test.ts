import { describe, expect, it } from 'vitest';
import {
  contextTone,
  omitCd,
  toolHeadline,
  usageTone,
} from './format.ts';

describe('上限が近いときの色', () => {
  it('80% で黄、95% で赤。コンテキストは切り替えの線までの進み具合で決める', () => {
    expect([usageTone(0.5), usageTone(0.8), usageTone(0.95)]).toEqual(['', 'warn', 'danger']);
    expect([contextTone(0.2, 0.4), contextTone(0.33, 0.4), contextTone(0.39, 0.4)]).toEqual(['', 'warn', 'danger']);
  });
});

describe('omitCd', () => {
  const cwd = 'D:\\Users\\me\\repo';
  it('作業フォルダへの cd は、書き方が違っても省く', () => {
    for (const cd of ['cd /d/Users/me/repo; ', 'cd "D:/Users/me/repo" && ', "cd 'D:\\Users\\me\\repo\\'\n", 'Set-Location d:\\users\\me\\repo; ']) {
      expect(omitCd(`${cd}git status`, cwd)).toBe('git status');
    }
    expect(omitCd('cd /home/me/repo && ls', '/home/me/repo')).toBe('ls');
    expect(toolHeadline('Bash', { command: 'cd /d/Users/me/repo\nls\npwd' }, cwd)).toBe('ls');
  });
  it('ほかのフォルダへの cd や、cd だけのコマンドは残す', () => {
    for (const c of ['cd /d/Users/me/repo-main; ls', 'cd /d/Users/me/repo/src && ls', 'cd /d/Users/me/repo', 'cd /d/Users/me/repo || exit 1', 'git status']) {
      expect(omitCd(c, cwd)).toBe(c);
    }
    expect(omitCd('cd /home/me/Repo && ls', '/home/me/repo')).toBe('cd /home/me/Repo && ls');
    expect(omitCd('cd /d/Users/me/repo; ls', undefined)).toBe('cd /d/Users/me/repo; ls');
  });
});
