/**
 * ブラウザペインで開いてよい場所の判断（Electron に依存しない部分）。
 * 開けるのは、この PC の開発サーバー（localhost・127.0.0.1・[::1]）と、決まったフォルダの中のファイルだけ。
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** 渡されたもの（URL・ファイルの場所・localhost:3000 など）を URL にする */
export function toPreviewUrl(target: string, baseDir?: string): string {
  const t = target.trim();
  if (/^https?:\/\//i.test(t) || /^file:\/\//i.test(t)) return t;
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(t)) return `http://${t}`;
  if (/^:\d+/.test(t)) return `http://localhost${t}`;
  const file = path.isAbsolute(t) ? t : path.resolve(baseDir ?? process.cwd(), t);
  return pathToFileURL(file).toString();
}

/**
 * アプリの中で開いてよい URL か。
 * allowedRoots：ファイルを開いてよいフォルダ（プロジェクト・作業フォルダ・添付の置き場など）
 */
export function isAllowedPreviewUrl(url: string, allowedRoots: readonly string[]): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol === 'http:' || u.protocol === 'https:') return LOCAL_HOSTS.has(u.hostname);
  if (u.protocol === 'about:' && url === 'about:blank') return true;
  if (u.protocol !== 'file:') return false;
  let file: string;
  try {
    file = path.resolve(fileURLToPath(u));
  } catch {
    return false;
  }
  const norm = (p: string) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  return allowedRoots.some((root) => {
    const rel = path.relative(norm(root), norm(file));
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  });
}
