import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * Where the shop's data lives.
 *
 * HARD REQUIREMENT (§4.1): data must NOT live in the install folder, so that
 * reinstalling or updating the app can never delete a shop's sales history.
 * On Windows that means `%ProgramData%\GroceryPOS` — readable and writable by
 * every user of the machine, and untouched by the NSIS uninstaller.
 *
 * This module deliberately does NOT import `electron`, so services and tests
 * can use it outside the Electron runtime.
 */

export interface AppPaths {
  /** Root data directory. */
  dataDir: string;
  /** The SQLite file. */
  dbFile: string;
  /** Automatic and manual backups. */
  backupsDir: string;
  /** Rotating log files. */
  logsDir: string;
  /** Product images copied in by the shop. */
  imagesDir: string;
  /** CSV/Excel/PDF exports the shop generates. */
  exportsDir: string;
  /** Scratch space (receipt HTML before printing, import previews). */
  tmpDir: string;
  /** The signed licence file. */
  licenseFile: string;
}

const APP_FOLDER = 'GroceryPOS';

/** Resolves the data root for this platform, honouring `GROCERYPOS_DATA_DIR`. */
export function resolveDataDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.GROCERYPOS_DATA_DIR;
  if (override !== undefined && override.trim() !== '') return resolve(override);

  if (process.platform === 'win32') {
    const programData = env.ProgramData ?? env.ALLUSERSPROFILE ?? 'C:\\ProgramData';
    return join(programData, APP_FOLDER);
  }
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', APP_FOLDER);
  }
  const xdg = env.XDG_DATA_HOME;
  return join(xdg !== undefined && xdg !== '' ? xdg : join(homedir(), '.local', 'share'), APP_FOLDER);
}

/** Computes every path from a data root (no side effects). */
export function appPaths(dataDir: string = resolveDataDir()): AppPaths {
  return {
    dataDir,
    dbFile: join(dataDir, 'db', 'shop.db'),
    backupsDir: join(dataDir, 'backups'),
    logsDir: join(dataDir, 'logs'),
    imagesDir: join(dataDir, 'images'),
    exportsDir: join(dataDir, 'exports'),
    tmpDir: join(dataDir, 'tmp'),
    licenseFile: join(dataDir, 'license.key'),
  };
}

/** Creates every directory the app writes to. Safe to call repeatedly. */
export function ensureAppDirs(paths: AppPaths): AppPaths {
  for (const dir of [
    paths.dataDir,
    join(paths.dataDir, 'db'),
    paths.backupsDir,
    paths.logsDir,
    paths.imagesDir,
    paths.exportsDir,
    paths.tmpDir,
  ]) {
    mkdirSync(dir, { recursive: true });
  }
  return paths;
}
