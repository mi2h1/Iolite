import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * セーブデータに書く前に、API キーなどの秘密情報を伏せ字にする。
 * セーブデータは GitHub に push されるので、ここを通さずに書き込まないこと。
 */

interface SecretPattern {
  kind: string;
  pattern: RegExp;
}

/** 形で見分けられる秘密情報。上から順に置き換える */
const PATTERNS: SecretPattern[] = [
  {
    kind: '秘密鍵',
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  },
  { kind: 'Anthropic', pattern: /sk-ant-[A-Za-z0-9_-]{10,}/g },
  { kind: 'OpenAI', pattern: /sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}/g },
  { kind: 'Google', pattern: /AIza[0-9A-Za-z_-]{35}/g },
  { kind: 'GitHub', pattern: /github_pat_[A-Za-z0-9_]{22,}/g },
  { kind: 'GitHub', pattern: /gh[pousr]_[A-Za-z0-9]{36,}/g },
  { kind: 'AWS', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { kind: 'Slack', pattern: /xox[abprs]-[A-Za-z0-9-]{10,}/g },
];

export const redactedLabel = (kind: string) => `[伏せ字:${kind}]`;

export interface RedactResult {
  text: string;
  /** 伏せ字にした箇所の数 */
  count: number;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * 文字列の中の秘密情報を伏せ字にする。
 * @param knownSecrets `.env` などから集めた、そのまま一致させたい値
 */
export function redactText(text: string, knownSecrets: readonly string[] = []): RedactResult {
  let out = text;
  let count = 0;
  // 長いものから置き換える（短い値が長い値の一部を先に壊さないように）
  const known = [...new Set(knownSecrets)].filter((v) => v.length >= 8).sort((a, b) => b.length - a.length);
  for (const value of known) {
    out = out.replace(new RegExp(escapeRegExp(value), 'g'), () => {
      count += 1;
      return redactedLabel('.env');
    });
  }
  for (const { kind, pattern } of PATTERNS) {
    out = out.replace(pattern, () => {
      count += 1;
      return redactedLabel(kind);
    });
  }
  return { text: out, count };
}

/** オブジェクトや配列の中の文字列もまとめて伏せ字にする（log.jsonl の1行など） */
export function redactDeep<T>(value: T, knownSecrets: readonly string[] = []): { value: T; count: number } {
  let count = 0;
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') {
      const r = redactText(v, knownSecrets);
      count += r.count;
      return r.text;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (typeof v === 'object' && v !== null) {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    }
    return v;
  };
  return { value: walk(value) as T, count };
}

/** 秘密らしい名前のキー */
const SECRET_KEY_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASS|PRIVATE|CREDENTIAL|AUTH|DSN|DATABASE_URL|WEBHOOK/i;

/** 名前が秘密らしくなくても、ランダムな文字列に見える値は秘密として扱う */
const looksRandom = (v: string) =>
  v.length >= 20 && !/\s/.test(v) && /[A-Za-z]/.test(v) && /\d/.test(v) && !/^https?:\/\/[^@]*$/.test(v);

/** `.env` 形式の文字列から、伏せ字にすべき値を取り出す */
export function parseEnvSecrets(content: string): string[] {
  const values: string[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1] ?? '';
    let value = (m[2] ?? '').trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, '');
    }
    if (value.length < 8) continue;
    if (SECRET_KEY_NAME.test(key) || looksRandom(value)) values.push(value);
  }
  return values;
}

/** プロジェクトのルートにある `.env`、`.env.local` などから秘密の値を集める（`.env.example` は除く） */
export function collectEnvSecrets(projectRoot: string): string[] {
  let names: string[];
  try {
    names = readdirSync(projectRoot);
  } catch {
    return [];
  }
  const values: string[] = [];
  for (const name of names) {
    if (!/^\.env(\..+)?$/.test(name) || /\.(example|sample|template)$/.test(name)) continue;
    try {
      values.push(...parseEnvSecrets(readFileSync(path.join(projectRoot, name), 'utf8')));
    } catch {
      // 読めないファイルは飛ばす
    }
  }
  return values;
}
