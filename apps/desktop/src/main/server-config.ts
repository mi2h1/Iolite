/**
 * サーバーモードの設定（端末ローカル。userData の server.json）。
 * 合言葉は OS の仕組み（safeStorage）で暗号化して置く。既定は端末モード（アプリの中のエンジン）。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export interface ServerConfig {
  enabled: boolean;
  url: string;
  token: string;
}

/** 合言葉の暗号化（テストで差し替えられるように分ける） */
export interface Vault {
  encrypt(text: string): string;
  decrypt(data: string): string;
}

export function loadServerConfig(file: string, vault: Vault): ServerConfig {
  try {
    const data = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    const url = typeof data['url'] === 'string' ? data['url'] : '';
    const token = typeof data['token'] === 'string' && data['token'] ? vault.decrypt(data['token']) : '';
    return { enabled: data['enabled'] === true && !!url && !!token, url, token };
  } catch {
    return { enabled: false, url: '', token: '' };
  }
}

export function saveServerConfig(file: string, config: ServerConfig, vault: Vault): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const data = { enabled: config.enabled, url: config.url, token: config.token ? vault.encrypt(config.token) : '' };
  writeFileSync(file, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
}
