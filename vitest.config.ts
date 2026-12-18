import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@upipay/qr': new URL('./packages/qr/src/index.ts', import.meta.url).pathname,
    },
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['packages/*/tests/**/*.test.ts'],
    testTimeout: 10000,
  },
});
