import { afterEach, describe, expect, it } from 'vitest';
import { AppError } from '@grocerypos/shared';
import { DEFAULT_SETTINGS, readSetting, readSettings, writeSettings } from '@main/services/settings.service.js';
import { allMeta, ensureDeviceId, getMeta, META_KEYS, setMeta } from '@main/services/meta.service.js';
import { makeTestContext, type TestCtx } from './helpers/context.js';

let t: TestCtx | null = null;
afterEach(() => {
  t?.cleanup();
  t = null;
});

describe('settings', () => {
  it('returns the defaults for a fresh install', () => {
    t = makeTestContext();
    expect(readSettings(t.ctx.db)).toEqual(DEFAULT_SETTINGS);
    expect(readSettings(t.ctx.db).language).toBe('ar');
    expect(readSettings(t.ctx.db).digits).toBe('western');
    expect(readSettings(t.ctx.db).paperWidth).toBe(80);
  });

  it('writes and reads back a patch', () => {
    t = makeTestContext();
    const after = writeSettings(t.ctx.db, { language: 'fr', paperWidth: 58, printerName: 'XP-80C' });
    expect(after.language).toBe('fr');
    expect(after.paperWidth).toBe(58);
    expect(after.printerName).toBe('XP-80C');
    expect(readSetting(t.ctx.db, 'language')).toBe('fr');
    // Untouched keys keep their default.
    expect(after.expiryWarningDays).toBe(DEFAULT_SETTINGS.expiryWarningDays);
  });

  it('rejects an unknown key', () => {
    t = makeTestContext();
    expect(() => writeSettings(t!.ctx.db, { nope: 1 } as never)).toThrow(/unknown setting/);
  });

  it('validates every constrained value', () => {
    t = makeTestContext();
    const bad: [Record<string, unknown>, RegExp][] = [
      [{ language: 'en' }, /ar or fr/],
      [{ digits: 'roman' }, /western or arabic/],
      [{ theme: 'neon' }, /invalid theme/],
      [{ paperWidth: 72 }, /58 or 80/],
      [{ dayStartHour: 24 }, /0\.\.23/],
      [{ dayStartHour: 1.5 }, /0\.\.23/],
      [{ cashRoundingCentimes: -1 }, /cash rounding/],
      [{ expiryWarningDays: 0 }, /1\.\.365/],
      [{ backupKeepCount: 0 }, /1\.\.365/],
      [{ weighedBarcodePrefix: 'abc' }, /prefix/],
    ];
    for (const [patch, pattern] of bad) {
      expect(() => writeSettings(t!.ctx.db, patch as never), JSON.stringify(patch)).toThrow(pattern);
    }
    // Nothing was persisted by the failed writes.
    expect(readSettings(t.ctx.db)).toEqual(DEFAULT_SETTINGS);
  });

  it('accepts the valid edge values', () => {
    t = makeTestContext();
    expect(() =>
      writeSettings(t!.ctx.db, {
        dayStartHour: 23,
        cashRoundingCentimes: 500,
        expiryWarningDays: 365,
        backupKeepCount: 1,
        weighedBarcodePrefix: '',
      }),
    ).not.toThrow();
  });

  it('survives a corrupt stored value by falling back to the default', () => {
    t = makeTestContext();
    t.ctx.db
      .prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
      .run('paperWidth', 'not-json', t.ctx.now());
    expect(readSettings(t.ctx.db).paperWidth).toBe(DEFAULT_SETTINGS.paperWidth);
  });

  it('is persisted in one transaction', () => {
    t = makeTestContext();
    expect(() => writeSettings(t!.ctx.db, { language: 'fr', paperWidth: 72 as never })).toThrow(AppError);
    expect(readSettings(t.ctx.db).language).toBe('ar');
  });
});

describe('app_meta', () => {
  it('creates a stable device id exactly once', () => {
    t = makeTestContext();
    const first = ensureDeviceId(t.ctx.db);
    const second = ensureDeviceId(t.ctx.db);
    expect(first).toBe(second);
    expect(getMeta(t.ctx.db, META_KEYS.deviceId)).toBe(first);
    expect(getMeta(t.ctx.db, META_KEYS.installedAt)).not.toBeNull();
  });

  it('upserts values and lists them for diagnostics', () => {
    t = makeTestContext();
    setMeta(t.ctx.db, 'x', '1');
    setMeta(t.ctx.db, 'x', '2');
    expect(getMeta(t.ctx.db, 'x')).toBe('2');
    expect(getMeta(t.ctx.db, 'missing')).toBeNull();
    expect(allMeta(t.ctx.db).x).toBe('2');
  });
});
