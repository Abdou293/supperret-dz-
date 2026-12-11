/**
 * @grocerypos/shared — pure, dependency-free logic used by the desktop app,
 * the owner PWA, the admin panel and the Supabase edge functions.
 *
 * Nothing here may import Electron, React, better-sqlite3 or `node:fs`:
 * it must stay runnable in a browser, in Node and in Deno.
 */

export * from './money.js';
export * from './quantity.js';
export * from './ids.js';
export * from './permissions.js';
export * from './text.js';
export * from './time.js';
export * from './errors.js';
export * from './types.js';
export * from './barcode.js';
export * from './csv.js';
export * from './catalog.js';
export * from './sale-math.js';
export * from './scanner.js';
export * from './pos.js';
export * from './barcode-svg.js';
export * from './receipt.js';
export * from './partners.js';
export * from './reports.js';
export * from './license-format.js';
