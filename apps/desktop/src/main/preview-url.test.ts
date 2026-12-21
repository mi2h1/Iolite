import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isAllowedPreviewUrl, toPreviewUrl } from './preview-url.ts';

const root = path.resolve('work', 'project');

describe('ブラウザペインで開いてよい場所', () => {
  it('URL・localhost の略記・ファイルの場所を URL にする', () => {
    expect(toPreviewUrl('http://localhost:5173/a')).toBe('http://localhost:5173/a');
    expect(toPreviewUrl('localhost:3000')).toBe('http://localhost:3000');
    expect(toPreviewUrl(':8080')).toBe('http://localhost:8080');
    expect(toPreviewUrl('logo.html', root)).toBe(pathToFileURL(path.join(root, 'logo.html')).toString());
  });

  it('開発サーバーと、決まったフォルダの中のファイルだけを開く', () => {
    expect(isAllowedPreviewUrl('http://localhost:5173/', [root])).toBe(true);
    expect(isAllowedPreviewUrl('http://127.0.0.1:8787/x', [root])).toBe(true);
    expect(isAllowedPreviewUrl('http://[::1]:3000/', [root])).toBe(true);
    expect(isAllowedPreviewUrl('https://example.com/', [root])).toBe(false);
    expect(isAllowedPreviewUrl('http://192.168.0.2:3000/', [root])).toBe(false);
    expect(isAllowedPreviewUrl(pathToFileURL(path.join(root, 'logos', 'a.svg')).toString(), [root])).toBe(true);
    expect(isAllowedPreviewUrl(pathToFileURL(path.resolve('work', 'other', 'a.html')).toString(), [root])).toBe(false);
    expect(isAllowedPreviewUrl(pathToFileURL(path.join(root, '..', 'project-evil', 'a.html')).toString(), [root])).toBe(false);
    expect(isAllowedPreviewUrl('javascript:alert(1)', [root])).toBe(false);
  });
});
