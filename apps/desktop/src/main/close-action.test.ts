import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isCloseAction, loadCloseAction, saveCloseAction } from './close-action.ts';

let dir = '';
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'iolite-close-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('閉じるときの動き', () => {
  it('選んだほうを覚える', () => {
    const file = path.join(dir, 'close-action.json');
    saveCloseAction(file, 'tray');
    expect(loadCloseAction(file)).toBe('tray');
    saveCloseAction(file, 'quit');
    expect(loadCloseAction(file)).toBe('quit');
  });

  it('設定がない・壊れているときは終了する', () => {
    const file = path.join(dir, 'close-action.json');
    expect(loadCloseAction(file)).toBe('quit');
    for (const broken of ['{', 'null', '{"closeAction":"x"}', '[]']) {
      writeFileSync(file, broken, 'utf8');
      expect(loadCloseAction(file)).toBe('quit');
    }
    expect(isCloseAction('hide')).toBe(false);
  });
});
