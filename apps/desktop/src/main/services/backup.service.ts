import BetterSqlite3 from 'better-sqlite3';
import { copyFileSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { AppError, type AuthSession, type BackupInfo } from '@grocerypos/shared';
import type { AppPaths } from '../runtime/paths.js';
import { AUDIT_ACTIONS, writeAudit } from './audit.service.js';
import type { AppContext } from './context.js';
import { getMeta, META_KEYS, setMeta } from './meta.service.js';

/**
 * Backups and restore.
 *
 * A backup is a consistent copy of the whole database made by SQLite's own online
 * backup API (safe while the shop keeps selling), then OPENED AND CHECKED before
 * it is trusted. Restore never overwrites the live file in place: the chosen file
 * is validated and staged, and the swap happens at the next start, before the
 * database is opened. A "before-restore" backup of the current data is always made first.
 */

const KEEP_AUTO = 14;
const AUTO_EVERY_MS = 20 * 3_600_000;
const NAME_RE = /^grocerypos-(\d{8}-\d{6})-(manual|auto|before-restore|before-update)\.db$/;
export const PENDING_RESTORE = 'restore-pending.db';

function stamp(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** Opens `file` read-only and runs SQLite's integrity check plus a shape check. Throws a friendly error. */
export function verifyDatabaseFile(file: string): { storeName: string | null } {
  let db: BetterSqlite3.Database | null = null;
  try {
    db = new BetterSqlite3(file, { readonly: true, fileMustExist: true });
    const check = db.pragma('integrity_check') as { integrity_check: string }[];
    if (check.length !== 1 || check[0]?.integrity_check !== 'ok') throw new Error('integrity_check failed');
    const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name));
    for (const t of ['stores', 'app_meta', 'sales', 'products', 'users']) if (!tables.has(t)) throw new Error(`missing table ${t}`);
    const row = db.prepare('SELECT name FROM stores LIMIT 1').get() as { name: string } | undefined;
    return { storeName: row?.name ?? null };
  } catch (error) {
    throw new AppError('VALIDATION', `not a valid backup: ${String(error)}`, { messageKey: 'backup.error.invalid' });
  } finally {
    db?.close();
  }
}

function infoOf(paths: AppPaths, fileName: string): BackupInfo | null {
  const m = NAME_RE.exec(fileName);
  if (m === null) return null;
  const st = statSync(join(paths.backupsDir, fileName));
  return { fileName, sizeBytes: st.size, createdAt: st.mtime.toISOString(), kind: m[2] as BackupInfo['kind'] };
}

export function listBackups(ctx: Pick<AppContext, 'paths'>): BackupInfo[] {
  if (!existsSync(ctx.paths.backupsDir)) return [];
  return readdirSync(ctx.paths.backupsDir)
    .map((f) => infoOf(ctx.paths, f))
    .filter((b): b is BackupInfo => b !== null)
    .sort((a, b) => b.fileName.localeCompare(a.fileName));
}

export async function createBackup(ctx: AppContext, kind: BackupInfo['kind'], session: AuthSession | null): Promise<BackupInfo> {
  // Two backups in the same second must not overwrite each other: move on to the next free second.
  let when = Date.now();
  let fileName = `grocerypos-${stamp(new Date(when))}-${kind}.db`;
  while (existsSync(join(ctx.paths.backupsDir, fileName))) {
    when += 1000;
    fileName = `grocerypos-${stamp(new Date(when))}-${kind}.db`;
  }
  const dest = join(ctx.paths.backupsDir, fileName);
  const tmp = `${dest}.part`;
  try {
    await ctx.db.backup(tmp);
    verifyDatabaseFile(tmp);
    renameSync(tmp, dest);
  } catch (error) {
    rmSync(tmp, { force: true });
    if (error instanceof AppError) throw error;
    throw new AppError('BACKUP_FAILED', `backup failed: ${String(error)}`, { messageKey: 'backup.error.failed' });
  }
  setMeta(ctx.db, META_KEYS.lastBackupAt, ctx.now(), ctx.now());
  if (kind === 'auto') pruneAuto(ctx);
  writeAudit(ctx, { action: AUDIT_ACTIONS.backupCreated, userId: session?.userId ?? null, userName: session?.userName ?? null, entityTable: null, entityId: null, metadata: { fileName, kind } });
  const info = infoOf(ctx.paths, fileName);
  if (info === null) throw new AppError('BACKUP_FAILED', 'backup vanished', { messageKey: 'backup.error.failed' });
  return info;
}

function pruneAuto(ctx: AppContext): void {
  const autos = listBackups(ctx).filter((b) => b.kind === 'auto');
  for (const old of autos.slice(KEEP_AUTO)) rmSync(join(ctx.paths.backupsDir, old.fileName), { force: true });
}

/** Called at start and then hourly: makes a daily automatic backup when the last one is old. */
export async function maybeAutoBackup(ctx: AppContext): Promise<BackupInfo | null> {
  if (ctx.storeId === null) return null;
  const last = getMeta(ctx.db, META_KEYS.lastBackupAt);
  if (last !== null && Date.parse(ctx.now()) - Date.parse(last) < AUTO_EVERY_MS) return null;
  return createBackup(ctx, 'auto', null);
}

/** Bytes of a listed backup (for "save a copy to USB"). Only names the app itself created are accepted. */
export function readBackup(ctx: Pick<AppContext, 'paths'>, fileName: string): Uint8Array {
  if (listBackups(ctx).every((b) => b.fileName !== fileName)) throw new AppError('NOT_FOUND', 'unknown backup', { messageKey: 'backup.error.unknown' });
  return readFileSync(join(ctx.paths.backupsDir, fileName));
}

/**
 * Validates `source` (a backup in the list, or a file the user picked in a native dialog),
 * backs up the current data, and stages the swap for the next start.
 */
export async function stageRestore(ctx: AppContext, source: { fileName: string } | { absolutePath: string }, session: AuthSession): Promise<{ storeName: string | null }> {
  let path: string;
  if ('fileName' in source) {
    if (listBackups(ctx).every((b) => b.fileName !== source.fileName)) throw new AppError('NOT_FOUND', 'unknown backup', { messageKey: 'backup.error.unknown' });
    path = join(ctx.paths.backupsDir, source.fileName);
  } else {
    path = source.absolutePath;
  }
  const { storeName } = verifyDatabaseFile(path);
  await createBackup(ctx, 'before-restore', session);
  const pending = join(ctx.paths.dataDir, 'db', PENDING_RESTORE);
  copyFileSync(path, `${pending}.part`);
  renameSync(`${pending}.part`, pending);
  writeAudit(ctx, { action: AUDIT_ACTIONS.backupRestoreStaged, userId: session.userId, userName: session.userName, entityTable: null, entityId: null, metadata: { from: 'fileName' in source ? source.fileName : 'external file' } });
  return { storeName };
}

/** Runs BEFORE the database is opened. Returns true when a staged restore was applied. */
export function applyPendingRestore(paths: AppPaths): boolean {
  const pending = join(paths.dataDir, 'db', PENDING_RESTORE);
  if (!existsSync(pending)) return false;
  try {
    verifyDatabaseFile(pending);
  } catch {
    rmSync(pending, { force: true });
    return false;
  }
  for (const ext of ['', '-wal', '-shm']) rmSync(`${paths.dbFile}${ext}`, { force: true });
  for (const ext of ['-wal', '-shm']) rmSync(`${pending}${ext}`, { force: true });
  renameSync(pending, paths.dbFile);
  return true;
}
