import { describe, expect, it } from 'vitest';
import { isSafeAddress, parseServerUrl } from './address.ts';

describe('つないでよい場所', () => {
  it('この PC の中と Tailscale だけを許す', () => {
    for (const a of ['127.0.0.1', '::1', '100.64.0.1', '100.127.255.254', 'fd7a:115c:a1e0::1']) expect(isSafeAddress(a)).toBe(true);
    for (const a of ['0.0.0.0', '::', '192.168.1.10', '10.0.0.1', '100.128.0.1', '100.63.0.1', '8.8.8.8', 'localhost', '']) {
      expect(isSafeAddress(a)).toBe(false);
    }
  });

  it('接続先の形をそろえ、外のアドレスは断る', () => {
    expect(parseServerUrl(' 127.0.0.1:47321 ')).toBe('http://127.0.0.1:47321');
    expect(parseServerUrl('http://iolite.tail1234.ts.net:47321/x')).toBe('http://iolite.tail1234.ts.net:47321');
    for (const u of ['http://example.com', 'http://203.0.113.5:47321', 'http://ts.net.example.com', 'ftp://127.0.0.1', 'http://a:b@127.0.0.1', '']) {
      expect(() => parseServerUrl(u)).toThrow();
    }
  });
});
