import { describe, expect, it } from 'vitest';
import { buildClaudeArgs } from './session.ts';

describe('buildClaudeArgs', () => {
  it('モード・モデル・思考の量を渡し、「すべて許可」へ途中から切り替えられるようにする', () => {
    const args = buildClaudeArgs({ cwd: '.', permissionMode: 'auto', model: 'sonnet', effort: 'high', name: 'Iolite：a／b' });
    expect(args[args.indexOf('--name') + 1]).toBe('Iolite：a／b');
    expect(args).toEqual(expect.arrayContaining(['--allow-dangerously-skip-permissions']));
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('auto');
    expect(args[args.indexOf('--model') + 1]).toBe('sonnet');
    expect(args[args.indexOf('--effort') + 1]).toBe('high');
    // 最初から全部を許可するフラグは使わない
    expect(args).not.toContain('--dangerously-skip-permissions');
  });

  it('省いたものは CLI の既定に任せる', () => {
    const args = buildClaudeArgs({ cwd: '.' });
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('default');
    expect(args).not.toContain('--model');
    expect(args).not.toContain('--effort');
  });
});
