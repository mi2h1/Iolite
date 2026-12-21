import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { resolveLink } from './links.ts';

const root = path.resolve('work', 'himabi');
const cwd = root;

describe('チャットのリンクの解釈', () => {
  it('localhost はブラウザペイン、ほかの http(s) は外のサイト', () => {
    expect(resolveLink('http://localhost:5173/a', cwd)).toMatchObject({ kind: 'local', url: 'http://localhost:5173/a' });
    expect(resolveLink('http://127.0.0.1:8787', cwd).kind).toBe('local');
    expect(resolveLink('https://github.com/mi2h1/Iolite', cwd)).toMatchObject({ kind: 'web' });
    expect(resolveLink('mailto:a@example.com', cwd).kind).toBe('other');
  });

  it('相対パスは作業フォルダから解き、行番号を取り外す', () => {
    expect(resolveLink('src/app.ts:42', cwd, root)).toMatchObject({
      kind: 'file',
      path: path.join(root, 'src', 'app.ts'),
      relative: 'src/app.ts',
      line: 42,
    });
    expect(resolveLink('docs/spec.md#L10-L20', cwd, root)).toMatchObject({ relative: 'docs/spec.md', line: 10 });
    expect(resolveLink('docs/%E4%BB%95%E6%A7%98.md', cwd, root)).toMatchObject({ relative: 'docs/仕様.md' });
  });

  it('絶対パスと file:// も読む。プロジェクトの外は相対パスを持たない', () => {
    const abs = path.join(root, 'README.md');
    expect(resolveLink(abs, cwd, root)).toMatchObject({ kind: 'file', path: abs, relative: 'README.md' });
    expect(resolveLink(pathToFileURL(abs).toString(), cwd, root)).toMatchObject({ kind: 'file', path: abs });
    const outside = resolveLink(path.resolve('work', 'other', 'a.txt'), cwd, root);
    expect(outside.relative).toBeUndefined();
  });
});
