import { describe, expect, it } from 'vitest';
import { isNotLoggedInMessage, parseAuthStatus } from './auth.ts';

describe('parseAuthStatus', () => {
  it('ログインの有無・方法・プラン・メールアドレスを取り、組織の ID などは捨てる', () => {
    const stdout = JSON.stringify({
      loggedIn: true,
      authMethod: 'claude.ai',
      email: 'someone@example.invalid',
      orgId: 'org-1',
      subscriptionType: 'max',
      planTier: 'max_5x',
    });
    const status = parseAuthStatus(stdout);
    expect(status).toEqual({ loggedIn: true, authMethod: 'claude.ai', plan: 'Max 5x', email: 'someone@example.invalid' });
    expect(JSON.stringify(status)).not.toContain('org-1');
  });

  it('ログインしていない・読めないとき', () => {
    expect(parseAuthStatus(JSON.stringify({ loggedIn: false, authMethod: 'none' }))).toEqual({
      loggedIn: false,
      authMethod: 'none',
      plan: undefined,
    });
    expect(parseAuthStatus('not json').loggedIn).toBe(false);
  });
});

describe('isNotLoggedInMessage', () => {
  it('CLI の「ログインしていない」の文言を見分ける', () => {
    expect(isNotLoggedInMessage('Not logged in · Please run /login')).toBe(true);
    expect(isNotLoggedInMessage('API Error: 500')).toBe(false);
  });
});
