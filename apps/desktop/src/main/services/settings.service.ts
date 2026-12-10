import type { AppSettings, Language, PaperWidth, ThemeMode } from '@grocerypos/shared';
import { AppError } from '@grocerypos/shared';
import type { SqliteDb } from '../db/connection.js';

/**
 * `settings` — one JSON-encoded value per key.
 *
 * Keys are flat strings so a new setting never needs a migration; the defaults
 * below are the single source of truth for "what the app does out of the box".
 */

export const DEFAULT_SETTINGS: Readonly<AppSettings> = Object.freeze({
  language: 'ar' as Language,
  digits: 'western' as const,
  theme: 'light' as ThemeMode,
  paperWidth: 80 as PaperWidth,
  printerName: null,
  openDrawerEnabled: false,
  autoPrintReceipt: false,
  dayStartHour: 0,
  cashRoundingCentimes: 0,
  weighedBarcodePrefix: '2',
  expiryWarningDays: 30,
  backupKeepCount: 30,
  firstRunCompleted: false,
  demoMode: false,
});

type SettingsKey = keyof AppSettings;

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function coerce<K extends SettingsKey>(key: K, value: unknown): AppSettings[K] | undefined {
  const fallback = DEFAULT_SETTINGS[key];
  if (value === undefined) return undefined;
  if (fallback === null) return value as AppSettings[K];
  if (typeof value === typeof fallback) return value as AppSettings[K];
  return undefined;
}

/** Reads every setting, filling anything missing or corrupt from the defaults. */
export function readSettings(db: SqliteDb): AppSettings {
  const rows = db.prepare<[], { key: string; value: string }>('SELECT key, value FROM settings').all();
  const stored = new Map(rows.map((r) => [r.key, r.value]));
  const out = { ...DEFAULT_SETTINGS } as AppSettings;

  for (const key of Object.keys(DEFAULT_SETTINGS) as SettingsKey[]) {
    const raw = stored.get(key);
    if (raw === undefined) continue;
    const parsed = coerce(key, parseJson(raw));
    if (parsed !== undefined) {
      (out[key] as AppSettings[SettingsKey]) = parsed;
    }
  }
  return out;
}

/** Reads one setting. */
export function readSetting<K extends SettingsKey>(db: SqliteDb, key: K): AppSettings[K] {
  return readSettings(db)[key];
}

const VALIDATORS: { [K in SettingsKey]?: (value: AppSettings[K]) => string | null } = {
  language: (v) => (v === 'ar' || v === 'fr' ? null : 'language must be ar or fr'),
  digits: (v) => (v === 'western' || v === 'arabic' ? null : 'digits must be western or arabic'),
  theme: (v) => (v === 'light' || v === 'dark' || v === 'system' ? null : 'invalid theme'),
  paperWidth: (v) => (v === 58 || v === 80 ? null : 'paper width must be 58 or 80'),
  dayStartHour: (v) => (Number.isInteger(v) && v >= 0 && v <= 23 ? null : 'day start hour must be 0..23'),
  cashRoundingCentimes: (v) =>
    Number.isInteger(v) && v >= 0 && v <= 10_000 ? null : 'cash rounding must be 0..10000 centimes',
  expiryWarningDays: (v) => (Number.isInteger(v) && v >= 1 && v <= 365 ? null : 'expiry warning must be 1..365 days'),
  backupKeepCount: (v) => (Number.isInteger(v) && v >= 1 && v <= 365 ? null : 'backup count must be 1..365'),
  weighedBarcodePrefix: (v) =>
    typeof v === 'string' && /^[0-9]{0,2}$/.test(v) ? null : 'weighed barcode prefix must be 0-2 digits',
};

/**
 * Writes a group of settings in one transaction.
 * Unknown keys are rejected, and every known key is validated, so a bad value
 * can never be persisted and break the till on next launch.
 */
export function writeSettings(db: SqliteDb, patch: Partial<AppSettings>, now = new Date().toISOString()): AppSettings {
  const entries = Object.entries(patch) as [SettingsKey, AppSettings[SettingsKey]][];
  for (const [key, value] of entries) {
    if (!(key in DEFAULT_SETTINGS)) {
      throw AppError.validation(`unknown setting "${String(key)}"`, { key });
    }
    const validate = VALIDATORS[key] as ((v: unknown) => string | null) | undefined;
    if (validate !== undefined) {
      const problem = validate(value);
      if (problem !== null) throw AppError.validation(problem, { key, value });
    }
  }

  const stmt = db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  );
  const apply = db.transaction(() => {
    for (const [key, value] of entries) stmt.run(key, JSON.stringify(value), now);
  });
  if (db.inTransaction) {
    for (const [key, value] of entries) stmt.run(key, JSON.stringify(value), now);
  } else {
    apply.immediate();
  }

  return readSettings(db);
}
