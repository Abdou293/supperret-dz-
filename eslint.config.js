import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

/**
 * Lint rules that protect the architecture, not just the formatting.
 *
 * The important ones are the `no-restricted-imports` blocks: they are what
 * stops somebody from importing `electron` into a service (which would make
 * the data layer untestable) or `better-sqlite3` into the renderer (which
 * would break the security boundary).
 */
export default tseslint.config(
  {
    ignores: [
      'apps/owner-pwa/public/**',
      '**/node_modules/**',
      '**/dist/**',
      '**/out/**',
      '**/release/**',
      '**/*.d.ts',
      'USB_PACKAGE/**',
    ],
  },

  js.configs.recommended,
  ...tseslint.configs.recommended,

  {
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.node, ...globals.es2023 },
    },
    rules: {
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      // U+202F (narrow no-break space) appears on purpose inside the money and
      // quantity parsers: it is the thousands separator we emit, so the parser
      // must strip it back out.
      'no-irregular-whitespace': ['error', { skipStrings: true, skipRegExps: true, skipTemplates: true }],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-param-reassign': 'error',
      'prefer-const': 'error',
      'object-shorthand': 'warn',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-imports': ['warn', { prefer: 'type-imports' }],
      '@typescript-eslint/no-non-null-assertion': 'error',
    },
  },

  // ---- Main process: no React, no DOM ------------------------------------
  {
    files: ['apps/desktop/src/main/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['react', 'react-dom', 'zustand', 'react-i18next'],
              message: 'The main process has no UI. Keep React out of src/main.',
            },
          ],
        },
      ],
    },
  },

  // ---- Services and db: no Electron, so they stay unit-testable ----------
  {
    files: ['apps/desktop/src/main/services/**/*.ts', 'apps/desktop/src/main/db/**/*.ts', 'apps/desktop/src/main/security/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'electron',
              message:
                'Services must run in plain Node so they can be tested. Put Electron behind PlatformAdapter in app-runtime.ts.',
            },
          ],
        },
      ],
    },
  },

  // ---- Renderer: no Node, no database, no Electron -----------------------
  {
    files: ['apps/desktop/src/renderer/**/*.{ts,tsx}'],
    languageOptions: {
      globals: { ...globals.browser },
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'electron', message: 'The renderer talks to the main process only through window.api.' },
            { name: 'better-sqlite3', message: 'The renderer NEVER touches the database (§2).' },
          ],
          patterns: [
            {
              group: ['node:*', 'fs', 'path', 'os', 'child_process', 'crypto'],
              message: 'No Node built-ins in the renderer: contextIsolation is on and nodeIntegration is off.',
            },
            {
              group: ['**/main/**'],
              message: 'The renderer must not import main-process code. Share types through src/preload/api.ts.',
            },
          ],
        },
      ],
    },
  },

  // ---- Tests and scripts: relaxed ----------------------------------------
  {
    files: ['**/tests/**/*.ts', '**/*.test.ts', '**/scripts/**/*.{ts,mjs,js}'],
    languageOptions: {
      // Smoke scripts run snippets inside the browser context via page.evaluate.
      globals: { ...globals.node, ...globals.browser },
    },
    rules: {
      'no-console': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },
);
