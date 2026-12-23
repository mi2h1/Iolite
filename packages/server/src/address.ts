/**
 * つないでよい場所の確かめ。サーバーは、この PC の中（127.0.0.1）と Tailscale の中だけで使う。
 * インターネットに公開すると、外からエージェントを動かせてしまう（AGENTS.md「セキュリティ」）。
 */
import { BlockList, isIP } from 'node:net';

const safe = new BlockList();
safe.addSubnet('127.0.0.0', 8, 'ipv4');
safe.addAddress('::1', 'ipv6');
// Tailscale が端末に割り当てる範囲
safe.addSubnet('100.64.0.0', 10, 'ipv4');
safe.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6');

/** この PC の中か、Tailscale のアドレスか */
export function isSafeAddress(address: string): boolean {
  const family = isIP(address);
  return family !== 0 && safe.check(address, family === 6 ? 'ipv6' : 'ipv4');
}

/** サーバーの名前として受け付けるか（Tailscale の名前は、外の DNS では Tailscale の中にしか向かない） */
export function isSafeHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  return h === 'localhost' || h.endsWith('.ts.net') || isSafeAddress(h);
}

/** 画面で入れた接続先を確かめて、形をそろえる */
export function parseServerUrl(input: string): string {
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(input.trim()) ? input.trim() : `http://${input.trim()}`);
  } catch {
    throw new Error('接続先を読み取れません');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('接続先は http か https にしてください');
  if (!isSafeHostname(url.hostname)) throw new Error('接続先は、この PC か Tailscale のアドレスだけ使えます');
  if (url.username || url.password) throw new Error('接続先に名前やパスワードは書けません');
  return url.origin;
}
