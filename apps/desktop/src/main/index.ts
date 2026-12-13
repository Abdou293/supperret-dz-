import { writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, session, shell, type BrowserWindowConstructorOptions } from 'electron';
import { AppRuntime, type PlatformAdapter } from './app-runtime.js';
import { maybeAutoBackup } from './services/backup.service.js';
import { isDemoRequested } from './services/demo.service.js';
import { resolveDataDir } from './runtime/paths.js';
import { registerIpc } from './ipc/register.js';
import { CLOUD_FUNCTIONS_URL } from './security/sync-config.js';
import { httpTransport } from './services/sync-http.js';
import type { EventName, EventPayloads } from '../preload/api.js';

/**
 * The Electron entry point — the ONLY file in `src/main` that imports
 * `electron`. Everything below it is plain Node, which is what makes the data
 * layer unit-testable.
 */

const isDev = !app.isPackaged;

/** One instance only: two copies of the till would fight over the database. */
if (!app.requestSingleInstanceLock()) {
  app.quit();
}

let mainWindow: BrowserWindow | null = null;
let runtime: AppRuntime | null = null;
let unregisterIpc: (() => void) | null = null;
let backupTimer: NodeJS.Timeout | null = null;
let syncTimer: NodeJS.Timeout | null = null;

function platformAdapter(): PlatformAdapter {
  return {
    openPath: async (path: string) => {
      const error = await shell.openPath(path);
      return error === '';
    },
    saveFile: async ({ suggestedName, bytes, defaultDir }) => {
      const ext = extname(suggestedName).replace('.', '').toLowerCase();
      const options = {
        defaultPath: join(defaultDir, basename(suggestedName)),
        filters: ext === '' ? [] : [{ name: ext.toUpperCase(), extensions: [ext] }],
      };
      const choice =
        mainWindow !== null && !mainWindow.isDestroyed()
          ? await dialog.showSaveDialog(mainWindow, options)
          : await dialog.showSaveDialog(options);
      if (choice.canceled || choice.filePath === '') return { savedAs: null };
      await writeFile(choice.filePath, bytes);
      return { savedAs: choice.filePath };
    },
    printHtml: async ({ html, deviceName, widthMm, heightMm }) => {
      const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } });
      try {
        await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
        await new Promise<void>((resolve, reject) => {
          win.webContents.print(
            {
              silent: true,
              printBackground: true,
              deviceName: deviceName ?? '',
              margins: { marginType: 'none' },
              pageSize: { width: Math.round(widthMm * 1000), height: Math.round((heightMm ?? 297) * 1000) },
            },
            (success, reason) => (success ? resolve() : reject(new Error(reason))),
          );
        });
      } finally {
        win.destroy();
      }
    },
    listPrinters: async () => {
      if (mainWindow === null || mainWindow.isDestroyed()) return [];
      return (await mainWindow.webContents.getPrintersAsync()).map((p) => p.name);
    },
    htmlToPdf: async (html) => {
      const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } });
      try {
        await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
        return new Uint8Array(await win.webContents.printToPDF({ pageSize: 'A4', printBackground: true, preferCSSPageSize: true }));
      } finally {
        win.destroy();
      }
    },
    pickDatabaseFile: async () => {
      const options = { properties: ['openFile' as const], filters: [{ name: 'GroceryPOS backup', extensions: ['db'] }] };
      const choice = mainWindow !== null && !mainWindow.isDestroyed() ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
      return choice.canceled ? null : (choice.filePaths[0] ?? null);
    },
    pickLicenseFile: async () => {
      const options = { properties: ['openFile' as const], filters: [{ name: 'Licence', extensions: ['lic', 'txt'] }] };
      const choice = mainWindow !== null && !mainWindow.isDestroyed() ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
      return choice.canceled ? null : (choice.filePaths[0] ?? null);
    },
    pickUpdateManifest: async () => {
      const options = { properties: ['openFile' as const], filters: [{ name: 'Update', extensions: ['manifest'] }] };
      const choice = mainWindow !== null && !mainWindow.isDestroyed() ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
      return choice.canceled ? null : (choice.filePaths[0] ?? null);
    },
    relaunch: () => {
      app.relaunch();
      app.quit(); // runs before-quit, so the database is closed cleanly before the swap
    },
    emit: <E extends EventName>(event: E, payload: EventPayloads[E]) => {
      if (mainWindow !== null && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(event, payload);
      }
    },
  };
}

function windowOptions(): BrowserWindowConstructorOptions {
  return {
    // Fits a 1366x768 shop screen with room to spare, and remembers nothing
    // fancy: low-end PCs do not need a frameless custom chrome.
    width: 1280,
    height: 760,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    backgroundColor: '#f6f7f9',
    autoHideMenuBar: true,
    title: 'GroceryPOS DZ',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      // Security baseline: the renderer gets no Node, no remote module, and a
      // separate context, so a bad paste in the UI cannot reach the database.
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false, // the preload needs `process.platform`; it exposes nothing else
      webSecurity: true,
      spellcheck: false,
      // No GPU assumptions (§4.1): shops run Windows on integrated graphics.
      backgroundThrottling: false,
    },
  };
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow(windowOptions());

  win.once('ready-to-show', () => {
    win.show();
    if (isDev) win.webContents.openDevTools({ mode: 'detach' });
  });

  // Never let the UI navigate away or open a second window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    const devServer = process.env.ELECTRON_RENDERER_URL;
    if (devServer === undefined || !url.startsWith(devServer)) event.preventDefault();
  });

  const devServer = process.env.ELECTRON_RENDERER_URL;
  if (isDev && devServer !== undefined) {
    void win.loadURL(devServer);
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'));
  }

  return win;
}

app.whenReady().then(
  () => {
    // The till needs no camera, microphone, geolocation or notifications: refuse every permission request.
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));

    runtime = AppRuntime.start({
      appVersion: app.getVersion(),
      platform: platformAdapter(),
      demo: isDemoRequested(resolveDataDir()),
      quickStart: isDev,
    });

    process.env.GROCERYPOS_VERSION = app.getVersion();
    // Cloud sync is optional: without a cloud address in this build the shop simply runs offline.
    const cloudUrl = process.env.GPOS_CLOUD_URL ?? CLOUD_FUNCTIONS_URL;
    if (cloudUrl !== '' && !isDemoRequested(resolveDataDir())) runtime.cloud = httpTransport(cloudUrl);
    unregisterIpc = registerIpc(ipcMain, runtime);

    mainWindow = createWindow();

    // Daily automatic backup: once at start, then an hourly check (only acts when the last one is old).
    const autoBackup = (): void => {
      const rt = runtime;
      if (rt === null) return;
      maybeAutoBackup(rt.ctx).catch((error: unknown) => rt.ctx.log.error('auto backup failed', { error: String(error) }));
    };
    const syncTick = (): void => { void runtime?.syncNow().catch(() => undefined); };
    setTimeout(syncTick, 20_000);
    syncTimer = setInterval(syncTick, 60_000);
    setTimeout(autoBackup, 15_000);
    backupTimer = setInterval(autoBackup, 3_600_000);

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow();
    });
  },
  (error: unknown) => {
    // Nothing is up yet, so there is no window to show a message in.
    process.stderr.write(`fatal: ${String(error)}\n`);
    app.exit(1);
  },
);

app.on('second-instance', () => {
  if (mainWindow !== null && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

/**
 * Clean shutdown: flush the WAL and record that the exit was orderly, so the
 * next launch knows whether to run the full integrity check.
 */
app.on('before-quit', () => {
  if (backupTimer !== null) clearInterval(backupTimer);
  if (syncTimer !== null) clearInterval(syncTimer);
  unregisterIpc?.();
  unregisterIpc = null;
  runtime?.shutdown();
  runtime = null;
});
