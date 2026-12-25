import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { loadPreviewMuted, savePreviewMuted } from './preview-muted.ts';

const dir = mkdtempSync(path.join(tmpdir(), 'iolite-muted-'));
const file = path.join(dir, 'preview-muted.json');
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it('ミュートの状態を覚える。ファイルがない・壊れているときは音を出す', () => {
  expect(loadPreviewMuted(file)).toBe(false);
  savePreviewMuted(file, true);
  expect(loadPreviewMuted(file)).toBe(true);
  savePreviewMuted(file, false);
  expect(loadPreviewMuted(file)).toBe(false);
  writeFileSync(file, '{');
  expect(loadPreviewMuted(file)).toBe(false);
});
