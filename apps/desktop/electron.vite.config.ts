import { resolve } from 'node:path';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';

/**
 * Three separate bundles:
 *  - main:     Node/Electron main process. Owns the SQLite database.
 *  - preload:  the only bridge; exposes a typed, allow-listed IPC surface.
 *  - renderer: the React UI. Sandboxed, no Node, no database access at all.
 */
export default defineConfig({
  main: {
    // `@grocerypos/shared` is TypeScript SOURCE in the monorepo, not a built
    // package, so it must be BUNDLED rather than left as a runtime import.
    plugins: [externalizeDepsPlugin({ exclude: ['@grocerypos/shared'] })],
    resolve: {
      alias: {
        '@grocerypos/shared': resolve('../../packages/shared/src/index.ts'),
        '@main': resolve('src/main'),
      },
    },
    build: {
      rollupOptions: {
        input: { index: resolve('src/main/index.ts') },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin({ exclude: ['@grocerypos/shared'] })],
    build: {
      rollupOptions: {
        input: { index: resolve('src/preload/index.ts') },
      },
    },
  },
  renderer: {
    root: 'src/renderer',
    plugins: [react()],
    resolve: {
      alias: {
        '@grocerypos/shared': resolve('../../packages/shared/src/index.ts'),
        '@renderer': resolve('src/renderer/src'),
      },
    },
    build: {
      rollupOptions: {
        input: { index: resolve('src/renderer/index.html') },
      },
    },
  },
});
