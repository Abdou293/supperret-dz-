import { AppError, type AuthSession, type LicenseStatus, type SyncStatus } from '@grocerypos/shared';
import { closeDatabase, openDatabase, type SqliteDb } from './db/connection.js';
import { checkIntegrity, isRepairable, repairDerivedData } from './db/integrity.js';
import { appPaths, ensureAppDirs, resolveDataDir, type AppPaths } from './runtime/paths.js';
import { createLogger, type Logger } from './runtime/logger.js';
import { ensureDeviceId, getMeta, META_KEYS, setMeta } from './services/meta.service.js';
import { readSettings } from './services/settings.service.js';
import { readStore } from './services/store.service.js';
import { applyPendingRestore } from './services/backup.service.js';
import { runSyncCycle, finishJoin, syncStatus as readSyncStatus, type CycleReport, type SyncTransport } from './services/sync.service.js';
import { demoDataDir, isDemoDatabase, populateDemo, resetDemoFolder } from './services/demo.service.js';
import { currentLicense } from './services/license.service.js';
import { AUDIT_ACTIONS, writeAudit } from './services/audit.service.js';
import { ImportSessions } from './services/import.service.js';
import { computeMachineId } from './security/machine-id.js';
import type { AppContext } from './services/context.js';
import type { EventName, EventPayloads } from '../preload/api.js';

/**
 * Things only Electron can do, behind an interface.
 *
 * Keeping this seam means every IPC handler can be unit-tested in plain Node
 * with a stub, and `src/main/index.ts` stays the only file that imports
 * `electron`.
 */
export interface PlatformAdapter {
  /** Opens a folder in the OS file manager. */
  openPath: (path: string) => Promise<boolean>;
  /**
   * Asks the user WHERE to save a file (native dialog) and writes it there.
   * The renderer never supplies a path: it can only offer bytes and a name.
   */
  saveFile: (request: { suggestedName: string; bytes: Uint8Array; defaultDir: string }) => Promise<{ savedAs: string | null }>;
  /** Prints an HTML document through the OS driver (`deviceName` null = the default printer). */
  printHtml: (job: { html: string; deviceName: string | null; widthMm: number; heightMm: number | null }) => Promise<void>;
  /** Names of the printers the OS knows about. */
  listPrinters: () => Promise<string[]>;
  /** Renders an HTML page to a PDF (A4). Absent in headless runs. */
  htmlToPdf?: (html: string) => Promise<Uint8Array>;
  /** Lets the user choose a database file in a native dialog; returns its path or null. */
  pickDatabaseFile?: () => Promise<string | null>;
  /** Lets the user choose a licence file (.lic / .txt); returns its path or null. */
  pickLicenseFile?: () => Promise<string | null>;
  pickUpdateManifest?: () => Promise<string | null>;
  /** Restarts the application (used to apply a staged restore). */
  relaunch?: () => void;
  /** Pushes a one-way event to the renderer. */
  emit: <E extends EventName>(event: E, payload: EventPayloads[E]) => void;
}

/** A platform adapter that does nothing — for tests and headless tools. */
export function nullPlatform(): PlatformAdapter {
  return {
    openPath: async () => false,
    saveFile: async () => ({ savedAs: null }),
    printHtml: async () => {},
    listPrinters: async () => [],
    emit: () => {},
  };
}

/**
 * The live application: one database, one logged-in session, one store.
 *
 * The session is held HERE, in the main process, and never travels to the
 * renderer as a token. The UI asks "who am I?" and gets a copy; it cannot
 * forge one, because every privileged handler reads this object, not the
 * request.
 */
export class AppRuntime {
  readonly paths: AppPaths;
  /** The real shop's data root (the demo lives in a subfolder of it). */
  readonly rootDataDir: string;
  readonly log: Logger;
  readonly db: SqliteDb;
  readonly machineId: string;
  readonly appVersion: string;
  readonly platform: PlatformAdapter;
  readonly ctx: AppContext;
  readonly startupIntegrityOk: boolean;
  /** Files being imported (held in memory between "choose file" and "import"). */
  readonly imports = new ImportSessions();

  private session: AuthSession | null = null;

  private constructor(init: {
    paths: AppPaths;
    rootDataDir: string;
    log: Logger;
    db: SqliteDb;
    machineId: string;
    appVersion: string;
    platform: PlatformAdapter;
    ctx: AppContext;
    startupIntegrityOk: boolean;
  }) {
    this.paths = init.paths;
    this.rootDataDir = init.rootDataDir;
    this.log = init.log;
    this.db = init.db;
    this.machineId = init.machineId;
    this.appVersion = init.appVersion;
    this.platform = init.platform;
    this.ctx = init.ctx;
    this.startupIntegrityOk = init.startupIntegrityOk;
  }

  /**
   * Boots the app: directories, database, migrations, integrity check,
   * device id, machine id, store.
   *
   * The integrity check runs BEFORE the window opens, and a cache mismatch is
   * repaired from the ledger on the spot — the shop should never be asked to
   * understand the difference between a ledger and a cache.
   */
  static start(options: {
    appVersion: string;
    platform?: PlatformAdapter;
    dataDir?: string;
    /** Open the isolated demo database (fills it on first use). */
    demo?: boolean;
    /** Skip the full integrity check (dev loop). */
    quickStart?: boolean;
  }): AppRuntime {
    const rootDataDir = options.dataDir ?? resolveDataDir();
    // The demo is disposable: every visit starts from a fresh fake shop, so it can never serve as a free real POS.
    if (options.demo === true) resetDemoFolder(rootDataDir);
    const paths = ensureAppDirs(appPaths(options.demo === true ? demoDataDir(rootDataDir) : rootDataDir));
    const log = createLogger({ dir: paths.logsDir, name: 'app' }).child('runtime');

    log.info('starting', { version: options.appVersion, dataDir: paths.dataDir });

    if (applyPendingRestore(paths)) log.info('staged restore applied');
    const { db, migration } = openDatabase({ file: paths.dbFile });
    if (migration.applied.length > 0) {
      log.info('migrations applied', { from: migration.from, to: migration.to, count: migration.applied.length });
    }

    const now = new Date().toISOString();
    const deviceId = ensureDeviceId(db, now);
    const machineId = computeMachineId();
    setMeta(db, META_KEYS.machineId, machineId, now);
    setMeta(db, META_KEYS.lastVersion, options.appVersion, now);
    if (getMeta(db, META_KEYS.installedVersion) === null) {
      setMeta(db, META_KEYS.installedVersion, options.appVersion, now);
    }

    const store = readStore(db);

    const ctx: AppContext = {
      db,
      paths,
      log: log.child('ctx'),
      deviceId,
      storeId: store?.id ?? null,
      now: () => new Date().toISOString(),
      appVersion: options.appVersion,
    };

    if (options.demo === true && store === null) populateDemo(ctx);

    // Integrity: quick on every launch, full when the last shutdown was dirty.
    const lastClean = getMeta(db, META_KEYS.lastCleanShutdownAt);
    const dirty = lastClean === null;
    const report = checkIntegrity(db, { quick: options.quickStart === true && !dirty });
    if (!report.ok) {
      log.warn('integrity problems found at startup', {
        problems: report.problems.length,
        stockMismatches: report.stockMismatches.length,
        balanceMismatches: report.balanceMismatches.length,
        batchMismatches: report.batchMismatches.length,
        catalogGaps: report.catalogGaps,
      });
      if (isRepairable(report)) {
        // Only the derived caches are wrong: rebuild them from the ledgers.
        const repaired = repairDerivedData(db);
        log.info('derived caches rebuilt', { ...repaired });
        if (store !== null) {
          writeAudit(ctx, {
            action: AUDIT_ACTIONS.databaseRepaired,
            metadata: { ...repaired, trigger: 'startup' },
          });
        }
      } else if (store !== null) {
        writeAudit(ctx, {
          action: AUDIT_ACTIONS.integrityProblem,
          metadata: { problems: report.problems.slice(0, 10) },
        });
      }
    }
    setMeta(db, META_KEYS.lastIntegrityCheckAt, now, now);
    // Mark the session dirty until a clean shutdown clears it.
    setMeta(db, META_KEYS.lastCleanShutdownAt, '', now);

    return new AppRuntime({
      paths,
      rootDataDir,
      log,
      db,
      machineId,
      appVersion: options.appVersion,
      platform: options.platform ?? nullPlatform(),
      ctx,
      startupIntegrityOk: report.problems.length === 0,
    });
  }

  /** The current till session, or `null`. */
  currentSession(): AuthSession | null {
    return this.session;
  }

  /** Replaces the session and tells the renderer. */
  setSession(session: AuthSession | null): void {
    this.session = session;
    this.platform.emit('session:changed', session);
  }

  /** Throws unless the first-run wizard has been completed. */
  requireStore(): string {
    if (this.ctx.storeId === null) {
      throw new AppError('VALIDATION', 'first run is not complete', { messageKey: 'errors.first_run_required' });
    }
    return this.ctx.storeId;
  }

  licenseStatus(): LicenseStatus {
    const real = currentLicense(this.db, this.machineId);
    // The demo shop is never read-only and never claims to be licensed.
    if (isDemoDatabase(this.ctx)) return { ...real, state: 'trial', readOnly: false, trialDaysLeft: null, syncActive: false, features: ['core'] };
    return real;
  }

  /** The cloud connection (null when this build has no cloud URL). Set by the main process. */
  cloud: SyncTransport | null = null;
  /** An installer whose signature and hash were verified and that waits for the owner's confirmation. */
  pendingUpdate: string | null = null;
  private syncing = false;

  syncStatus(): SyncStatus {
    const st = readSyncStatus(this.ctx);
    return {
      enabled: this.cloud !== null && st.enrolled && !st.paused,
      lastSyncAt: st.lastOkAt,
      pendingCount: st.pending,
      failedCount: st.parked,
      lastError: st.lastError,
      syncing: this.syncing,
    };
  }

  /** One push+pull round. Never throws: the POS must not care whether the cloud is reachable. */
  async syncNow(): Promise<CycleReport | null> {
    if (this.cloud === null || this.syncing) return null;
    const lic = this.licenseStatus();
    if (lic.state === 'licensed' && !lic.syncActive) return null;       // a licence without the sync add-on
    this.syncing = true;
    this.platform.emit('sync:changed', this.syncStatus());
    try {
      const report = await runSyncCycle(this.ctx, this.cloud);
      if (report.storeId !== null && this.ctx.storeId === null) finishJoin(this.ctx);
      return report;
    } finally {
      this.syncing = false;
      this.platform.emit('sync:changed', this.syncStatus());
    }
  }

  /** Flushes and closes everything. Records a CLEAN shutdown marker. */
  shutdown(): void {
    this.imports.clear();
    try {
      const now = new Date().toISOString();
      setMeta(this.db, META_KEYS.lastCleanShutdownAt, now, now);
    } catch (error) {
      this.log.warn('could not record clean shutdown', { error: String(error) });
    }
    try {
      closeDatabase(this.db);
    } catch (error) {
      this.log.error('error closing database', { error: String(error) });
    }
    this.log.info('stopped');
  }

  /** Everything the renderer needs on start-up, in one round trip. */
  bootstrap(): {
    appVersion: string;
    deviceId: string;
    store: ReturnType<typeof readStore>;
    settings: ReturnType<typeof readSettings>;
    license: LicenseStatus;
    demo: boolean;
    userCount: number;
    dbPath: string;
    dataDir: string;
  } {
    const store = readStore(this.db);
    this.ctx.storeId = store?.id ?? null;
    const userCount =
      store === null
        ? 0
        : this.db
            .prepare<[string], { c: number }>(
              'SELECT COUNT(*) AS c FROM users WHERE store_id = ? AND active = 1 AND deleted_at IS NULL',
            )
            .get(store.id)?.c ?? 0;

    return {
      appVersion: this.appVersion,
      deviceId: this.ctx.deviceId,
      store,
      settings: readSettings(this.db),
      license: this.licenseStatus(),
      demo: isDemoDatabase(this.ctx),
      userCount,
      dbPath: this.paths.dbFile,
      dataDir: this.paths.dataDir,
    };
  }
}
