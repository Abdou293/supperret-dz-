import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

/**
 * Tests run in plain Node (not Electron), so everything under `src/main`
 * except `index.ts` must stay free of `electron` imports. That is the rule
 * that keeps the database and business logic testable.
 */
export default defineConfig({
  resolve: {
    alias: {
      '@grocerypos/shared': resolve(__dirname, '../../packages/shared/src/index.ts'),
      '@main': resolve(__dirname, 'src/main'),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    pool: 'forks',
    testTimeout: 20_000,
  },
});
