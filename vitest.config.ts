import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.test.{ts,tsx}', 'apps/*/src/**/*.test.{ts,tsx}'],
    // git を何度も呼ぶ結合テストがあるので、時間の上限を長めにする
    testTimeout: 30_000,
    // git の名前の設定がない環境（GitHub Actions など）でもコミットできるようにする
    env: {
      GIT_AUTHOR_NAME: 'Iolite Test',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'Iolite Test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
    },
  },
});
