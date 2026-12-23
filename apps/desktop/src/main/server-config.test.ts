import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadServerConfig, saveServerConfig, type Vault } from './server-config.ts';

const dir = mkdtempSync(path.join(tmpdir(), 'iolite-server-config-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const vault: Vault = {
  encrypt: (t) => Buffer.from(t).toString('hex'),
  decrypt: (d) => Buffer.from(d, 'hex').toString(),
};

describe('サーバーモードの設定', () => {
  it('設定がない・壊れているときは端末モードになる', () => {
    expect(loadServerConfig(path.join(dir, 'none.json'), vault).enabled).toBe(false);
    const broken = path.join(dir, 'broken.json');
    writeFileSync(broken, '{');
    expect(loadServerConfig(broken, vault).enabled).toBe(false);
  });

  it('合言葉は、そのままでは書かない', () => {
    const file = path.join(dir, 'server.json');
    const config = { enabled: true, url: 'http://127.0.0.1:47321', token: 'himitsu-no-aikotoba' };
    saveServerConfig(file, config, vault);
    expect(readFileSync(file, 'utf8')).not.toContain(config.token);
    expect(loadServerConfig(file, vault)).toEqual(config);
  });

  it('合言葉がなければ、オンにしても端末モードのまま', () => {
    const file = path.join(dir, 'no-token.json');
    saveServerConfig(file, { enabled: true, url: 'http://127.0.0.1:1', token: '' }, vault);
    expect(loadServerConfig(file, vault).enabled).toBe(false);
  });
});
