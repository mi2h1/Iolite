import { describe, expect, it } from 'vitest';
import { getEngineInfo } from './index.js';

describe('getEngineInfo', () => {
  it('端末の OS とホスト名を返す', () => {
    const info = getEngineInfo();
    expect(info.name).toBe('iolite-engine');
    expect(info.platform).toBe(process.platform);
    expect(info.hostname.length).toBeGreaterThan(0);
  });
});
