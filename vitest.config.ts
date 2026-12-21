import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.test.{ts,tsx}', 'apps/*/src/**/*.test.{ts,tsx}'],
    // git を何度も呼ぶ結合テストがあるので、時間の上限を長めにする
    testTimeout: 30_000,
  },
});
