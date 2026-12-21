/**
 * Claude（デスクトップアプリの Code タブ・CLI）のセッションの記録を読み、Iolite へ取り込む候補にする。
 * 記録は ~/.claude/projects/<フォルダ名>/<セッションID>.jsonl。形式は公式の仕様ではないので、
 * 読めない行は飛ばし、知らない形は無視する。中身は一覧のために読むだけで、保存はしない。
 */
import { createReadStream, existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

/** 取り込みの候補になるセッション1つ */
export interface ClaudeSessionInfo {
  sessionId: string;
  /** セッションを動かした作業フォルダ */
  cwd: string;
  /** 表示名（付けた名前 → 自動で付いた名前 → 最初の発言） */
  title: string;
  /** 最初の発言（短く切ったもの） */
  firstPrompt: string;
  /** 作者の発言の数 */
  userTurns: number;
  /** 最後に動いた時刻（ISO） */
  lastAt: string;
  /** 記録を置いているフォルダ（メモリーもここ） */
  storeDir: string;
  /** 最後に作業していたブランチ（記録の gitBranch。途中で切り替えたなら最後のもの） */
  branch?: string;
}

/** Claude の設定の置き場（CLAUDE_CONFIG_DIR があればそちら） */
export function claudeConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  return env['CLAUDE_CONFIG_DIR'] || path.join(os.homedir(), '.claude');
}

/** Claude Code がそのフォルダのセッションの記録を置く場所（英数字以外を - にした名前のフォルダ） */
export function claudeStoreDirFor(cwd: string, projectsDir = path.join(claudeConfigDir(), 'projects')): string {
  return path.join(projectsDir, cwd.replace(/[^A-Za-z0-9]/g, '-'));
}

const clip = (s: string, n: number) => {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n)}…` : one;
};

/** 作者の発言の文字（コマンドの出力や、道具の結果は除く） */
function userText(message: unknown): string | undefined {
  if (typeof message !== 'object' || message === null) return undefined;
  const content = (message as { content?: unknown }).content;
  let text: string | undefined;
  if (typeof content === 'string') {
    text = content;
  } else if (Array.isArray(content)) {
    const parts = content
      .filter((b): b is { type: 'text'; text: string } => typeof b === 'object' && b?.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text);
    text = parts.length ? parts.join('\n') : undefined;
  }
  if (!text?.trim()) return undefined;
  // スラッシュコマンドとその出力、システムからの注意書きは発言に数えない
  if (/^\s*<(command-|local-command|system-reminder|bash-)/.test(text) || text.startsWith('Caveat:')) return undefined;
  return text;
}

/** 記録を1つ読む。作者の発言がなければ undefined */
export async function readSessionFile(file: string): Promise<ClaudeSessionInfo | undefined> {
  let cwd: string | undefined;
  let entrypoint: string | undefined;
  let customTitle: string | undefined;
  let aiTitle: string | undefined;
  let firstPrompt: string | undefined;
  let userTurns = 0;
  let lastAt = '';
  let branch: string | undefined;
  const lines = createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    let m: Record<string, unknown>;
    try {
      const v: unknown = JSON.parse(line);
      if (typeof v !== 'object' || v === null || Array.isArray(v)) continue;
      m = v as Record<string, unknown>;
    } catch {
      continue;
    }
    if (typeof m['timestamp'] === 'string' && m['timestamp'] > lastAt) lastAt = m['timestamp'];
    if (m['type'] === 'custom-title' && typeof m['customTitle'] === 'string') customTitle = m['customTitle'];
    if (m['type'] === 'ai-title' && typeof m['aiTitle'] === 'string') aiTitle = m['aiTitle'];
    if (m['type'] !== 'user' || m['isMeta'] || m['isSidechain']) continue;
    // ブランチは道具の結果の行にも付くので、発言かどうかを問わず最後のものを取る（HEAD は切り離された状態なので使わない）
    if (typeof m['gitBranch'] === 'string' && m['gitBranch'] && m['gitBranch'] !== 'HEAD') branch = m['gitBranch'];
    const text = userText(m['message']);
    if (!text) continue;
    userTurns += 1;
    firstPrompt ??= text;
    // 作業フォルダは最後の発言のものを使う（デスクトップアプリで途中から作業フォルダを変えたら、そちらに出す）
    if (typeof m['cwd'] === 'string' && m['cwd']) cwd = m['cwd'];
    if (!entrypoint && typeof m['entrypoint'] === 'string') entrypoint = m['entrypoint'];
  }
  if (!cwd || !firstPrompt || userTurns === 0) return undefined;
  // Iolite や Agent SDK から動かしたセッションは除く（Iolite のスレッドとして記録済み）
  if (entrypoint?.startsWith('sdk')) return undefined;
  if (!lastAt) lastAt = (await stat(file)).mtime.toISOString();
  return {
    sessionId: path.basename(file, '.jsonl'),
    cwd,
    title: clip(customTitle || aiTitle || firstPrompt, 80),
    firstPrompt: clip(firstPrompt, 160),
    userTurns,
    lastAt,
    storeDir: path.dirname(file),
    ...(branch ? { branch } : {}),
  };
}

/** 一時フォルダの中か（Iolite の動作確認などで作られたもの） */
function isTemporary(cwd: string): boolean {
  const rel = path.relative(path.resolve(os.tmpdir()), path.resolve(cwd));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * この端末のセッションを一覧にする。
 * SSH の先で動かしたもの（フォルダ名が ssh-）、一時フォルダのもの、フォルダがもうないものは除く
 */
export async function scanClaudeSessions(
  projectsDir = path.join(claudeConfigDir(), 'projects'),
  options: { includeTemporary?: boolean } = {},
): Promise<ClaudeSessionInfo[]> {
  if (!existsSync(projectsDir)) return [];
  const sessions: ClaudeSessionInfo[] = [];
  for (const dir of await readdir(projectsDir, { withFileTypes: true })) {
    if (!dir.isDirectory() || dir.name.startsWith('ssh-')) continue;
    const folder = path.join(projectsDir, dir.name);
    const files = (await readdir(folder)).filter((f) => f.endsWith('.jsonl'));
    for (const f of files) {
      const info = await readSessionFile(path.join(folder, f)).catch(() => undefined);
      if (!info || (!options.includeTemporary && isTemporary(info.cwd)) || !existsSync(info.cwd)) continue;
      sessions.push(info);
    }
  }
  return sessions.sort((a, b) => b.lastAt.localeCompare(a.lastAt));
}

/** そのフォルダのメモリー（memory/*.md）を1つの文にまとめる。なければ undefined */
export async function readClaudeMemory(storeDir: string): Promise<string | undefined> {
  const dir = path.join(storeDir, 'memory');
  if (!existsSync(dir)) return undefined;
  const files = (await readdir(dir)).filter((f) => f.endsWith('.md') && f !== 'MEMORY.md').sort();
  const parts: string[] = [];
  for (const f of files) {
    const text = (await readFile(path.join(dir, f), 'utf8')).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim();
    if (text) parts.push(`### ${f.replace(/\.md$/, '')}\n\n${text}`);
  }
  return parts.length ? parts.join('\n\n') : undefined;
}

/** project.md の中の、取り込んだメモリーの区切り */
const MEMORY_BEGIN = '<!-- iolite:claude-memory:begin -->';
const MEMORY_END = '<!-- iolite:claude-memory:end -->';

/** project.md にメモリーを書き込む（前に取り込んだものがあれば置き換える） */
export function mergeMemoryIntoNotes(notes: string | undefined, memory: string, date: string): string {
  const block = [
    MEMORY_BEGIN,
    `## Claude のメモリー（${date} に取り込み）`,
    '',
    memory.trim(),
    MEMORY_END,
  ].join('\n');
  const current = notes?.trimEnd() ?? '';
  const start = current.indexOf(MEMORY_BEGIN);
  const end = current.indexOf(MEMORY_END);
  if (start >= 0 && end > start) {
    return `${current.slice(0, start)}${block}${current.slice(end + MEMORY_END.length)}\n`;
  }
  return current ? `${current}\n\n${block}\n` : `${block}\n`;
}

/** project.md にメモリーを取り込み済みか */
export const hasImportedMemory = (notes: string | undefined) => !!notes?.includes(MEMORY_BEGIN);
