/**
 * チャットの中のリンクが何を指しているかを決める（Electron に依存しない部分）。
 * - http(s) の localhost・127.0.0.1・[::1] は「local」（ブラウザペインで開ける）、それ以外の http(s) は「web」
 * - file:// や、ファイルの場所（絶対・相対。末尾の :12 や #L12 は行番号）は「file」
 * - それ以外（mailto: など）は「other」（コピーだけ）
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export interface LinkInfo {
  kind: 'web' | 'local' | 'file' | 'other';
  /** リンクに書いてあったもの */
  href: string;
  /** web・local の URL、file の file:// の URL */
  url?: string;
  /** file の絶対パス（行番号を除いたもの） */
  path?: string;
  /** file の、プロジェクトのルート（なければ作業フォルダ）からの相対パス（区切りは /） */
  relative?: string;
  /** 行番号（:12・#L12 などから） */
  line?: number;
  /** ファイル・フォルダがあるか（file のみ。あとで確かめて入れる） */
  exists?: boolean;
  isDir?: boolean;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** 末尾の行番号（:12、:12:3、#L12、#L12-L20）を取り外す */
function splitLine(p: string): { file: string; line?: number } {
  const hash = /#L(\d+)(?:-L?\d+)?$/.exec(p);
  if (hash) return { file: p.slice(0, hash.index), line: Number(hash[1]) };
  const colon = /:(\d+)(?::\d+)?$/.exec(p);
  // Windows のドライブ文字（C:）と取り違えないよう、数字が続くときだけ
  if (colon && colon.index > 1) return { file: p.slice(0, colon.index), line: Number(colon[1]) };
  return { file: p };
}

/**
 * リンクを解釈する。cwd は相対パスの基準（スレッドの作業フォルダ）、root は相対パスで見せるときの基準（プロジェクトのルート）
 */
export function resolveLink(href: string, cwd: string, root?: string): LinkInfo {
  const raw = href.trim();
  if (/^https?:\/\//i.test(raw)) {
    try {
      const u = new URL(raw);
      return { kind: LOCAL_HOSTS.has(u.hostname) ? 'local' : 'web', href: raw, url: u.toString() };
    } catch {
      return { kind: 'other', href: raw };
    }
  }
  let filePart: string;
  if (/^file:\/\//i.test(raw)) {
    try {
      const { file, line } = splitLine(raw);
      const abs = fileURLToPath(file);
      return withRelative({ kind: 'file', href: raw, path: abs, url: pathToFileURL(abs).toString(), ...(line ? { line } : {}) }, cwd, root);
    } catch {
      return { kind: 'other', href: raw };
    }
  }
  // mailto: などの、ほかの種類のリンク（Windows のドライブ文字 C: は除く）
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^[a-z]:[\\/]/i.test(raw)) return { kind: 'other', href: raw };
  try {
    filePart = decodeURI(raw);
  } catch {
    filePart = raw;
  }
  const { file, line } = splitLine(filePart);
  if (!file) return { kind: 'other', href: raw };
  const abs = path.isAbsolute(file) ? path.resolve(file) : path.resolve(cwd, file);
  return withRelative({ kind: 'file', href: raw, path: abs, url: pathToFileURL(abs).toString(), ...(line ? { line } : {}) }, cwd, root);
}

function withRelative(info: LinkInfo, cwd: string, root?: string): LinkInfo {
  if (!info.path) return info;
  const base = root ?? cwd;
  const rel = path.relative(base, info.path);
  const inside = rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  return inside ? { ...info, relative: rel.split(path.sep).join('/') } : info;
}
