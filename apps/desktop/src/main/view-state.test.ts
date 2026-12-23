import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ViewStateFile } from './view-state.ts';

let dir = '';
let file = '';
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'iolite-view-'));
  file = path.join(dir, 'view-state.json');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('書いたものが、次に開いたときに残っている', () => {
  const a = new ViewStateFile(file, 60_000);
  a.set('iolite.compactThreads', '1');
  a.set('iolite.sideWidth', '233');
  a.flush();
  expect(new ViewStateFile(file).values).toEqual({ 'iolite.compactThreads': '1', 'iolite.sideWidth': '233' });
});

it('決まった名前と文字だけを受け、壊れたファイルでも始められる', () => {
  writeFileSync(file, '{"iolite.a":1,"iolite.b":"x","__proto__":"y"', 'utf8');
  const a = new ViewStateFile(file, 60_000);
  expect(a.values).toEqual({});
  a.set('other', 'x');
  a.set('iolite.a', 1);
  a.flush();
  expect(existsSync(`${file}.tmp`)).toBe(false);
  expect(a.values).toEqual({});
});
