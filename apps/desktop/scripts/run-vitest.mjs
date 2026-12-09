#!/usr/bin/env node
/**
 * Runs Vitest on ELECTRON'S Node binary (ELECTRON_RUN_AS_NODE=1).
 *
 * Why: `better-sqlite3` is a native addon compiled for Electron's Node ABI
 * (electron-builder install-app-deps does that on postinstall). Plain `node`
 * cannot load that binary. Running the tests on Electron's own Node means the
 * tests exercise the EXACT native build that ships to the shop — no second
 * compile, no ABI drift between "tested" and "shipped".
 *
 * No display is needed: ELECTRON_RUN_AS_NODE makes Electron behave as Node.
 * Works the same on Windows and Linux, so no cross-env dependency.
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(here, '..');

/** Absolute path to the Electron executable for this platform. */
const electronPath = require('electron');
const vitestEntry = require.resolve('vitest/vitest.mjs');

const args = process.argv.slice(2);
if (args.length === 0) args.push('run');

const child = spawn(electronPath, [vitestEntry, ...args], {
  cwd: appDir,
  stdio: 'inherit',
  env: {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    // Vitest forks workers with process.execPath (= electron); keep the flag.
    NODE_OPTIONS: process.env.NODE_OPTIONS ?? '',
  },
});

child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
