import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { collectEnvSecrets, parseEnvSecrets, redactDeep, redactText } from './redact.ts';

// テスト用の値は実在しないダミー（文字の並びだけ本物に似せている）
const fake = {
  anthropic: 'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abc',
  openai: 'sk-proj-AbCdEfGhIjKlMnOpQrStUvWx0123',
  google: 'AIzaSyA1234567890abcdefghijklmnopqrstuv',
  githubClassic: 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8',
  githubFine: 'github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz',
  aws: 'AKIAIOSFODNN7EXAMPLE',
  slack: 'xoxb-1234567890-abcdefghij',
};

describe('redactText', () => {
  it.each(Object.entries(fake))('%s のキーを伏せ字にする', (_, secret) => {
    const r = redactText(`値は ${secret} です`);
    expect(r.text).not.toContain(secret);
    expect(r.text).toMatch(/^値は \[伏せ字:[^\]]+\] です$/);
    expect(r.count).toBe(1);
  });

  it('Anthropic のキーは Anthropic として伏せる（OpenAI と取り違えない）', () => {
    expect(redactText(fake.anthropic).text).toBe('[伏せ字:Anthropic]');
  });

  it('秘密鍵のブロックを丸ごと伏せる', () => {
    const key = [
      '-----BEGIN OPENSSH PRIVATE KEY-----',
      'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ',
      'AAAAMwAAAAtzc2gtZWQyNTUxOQ',
      '-----END OPENSSH PRIVATE KEY-----',
    ].join('\n');
    const r = redactText(`鍵:\n${key}\n以上`);
    expect(r.text).toBe('鍵:\n[伏せ字:秘密鍵]\n以上');
  });

  it('.env から集めた値をそのまま伏せる', () => {
    const r = redactText('接続先 postgres://u:hunter2hunter2@db/x', ['hunter2hunter2']);
    expect(r.text).toBe('接続先 postgres://u:[伏せ字:.env]@db/x');
  });

  it('普通の文章や短い値は変えない', () => {
    const text = 'sk-ant は Anthropic のキーの頭に付く文字です。ghp_ も同じ。AKIA だけでは伏せない。';
    expect(redactText(text, ['short'])).toEqual({ text, count: 0 });
  });
});

describe('redactDeep', () => {
  it('オブジェクトや配列の中の文字列も伏せ、数と真偽値はそのまま', () => {
    const input = { role: 'user', n: 1, ok: true, content: [{ text: `key=${fake.google}` }] };
    const r = redactDeep(input);
    expect(r.value).toEqual({ role: 'user', n: 1, ok: true, content: [{ text: 'key=[伏せ字:Google]' }] });
    expect(r.count).toBe(1);
    expect(input.content[0]?.text).toContain(fake.google); // 元は書き換えない
  });
});

describe('.env の読み取り', () => {
  it('秘密らしい名前の値と、ランダムに見える値だけを取り出す', () => {
    const env = [
      '# コメント',
      'API_KEY=abcdefgh1234',
      'export DB_PASSWORD="p@ss word 123"',
      "SESSION_SECRET='single-quoted-secret'",
      'PORT=5173',
      'HOST=127.0.0.1',
      'APP_URL=http://localhost:5173',
      'SOME_ID=Zx81Kq0Lm2Nb7Vc4Xs9Pd3',
      'SHORT_TOKEN=abc',
      'DEBUG=true # 末尾のコメント',
    ].join('\n');
    expect(parseEnvSecrets(env)).toEqual([
      'abcdefgh1234',
      'p@ss word 123',
      'single-quoted-secret',
      'Zx81Kq0Lm2Nb7Vc4Xs9Pd3',
    ]);
  });

  describe('collectEnvSecrets', () => {
    let dir = '';
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it('.env と .env.local を読み、.env.example は読まない', () => {
      dir = mkdtempSync(path.join(tmpdir(), 'iolite-env-'));
      writeFileSync(path.join(dir, '.env'), 'API_KEY=from-dot-env-123\n');
      writeFileSync(path.join(dir, '.env.local'), 'TOKEN=from-local-4567\n');
      writeFileSync(path.join(dir, '.env.example'), 'API_KEY=example-value-999\n');
      expect(collectEnvSecrets(dir).sort()).toEqual(['from-dot-env-123', 'from-local-4567']);
    });

    it('フォルダがなければ空', () => {
      dir = path.join(tmpdir(), 'iolite-not-exists-xyz');
      expect(collectEnvSecrets(dir)).toEqual([]);
    });
  });
});
