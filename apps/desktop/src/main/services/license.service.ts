import { AppError, addDays, daysBetween, todayLocal, type LicensePayload, type LicenseStatus } from '@grocerypos/shared';
import { LICENSE_PUBLIC_KEY_B64 } from '../security/license-key.js';
import { verifyLicense } from '../security/license-verify.js';
import type { SqliteDb } from '../db/connection.js';
import { getMeta, META_KEYS, setMeta } from './meta.service.js';

/**
 * Licensing — trial handling.
 *
 * The 14-day trial, the read-only fallback, and the offline Ed25519 licence
 * check (`security/license-verify.ts`). See docs/licensing.md.
 */

export const TRIAL_DAYS = 14;

/** Starts the trial clock on first launch and returns the start date. */
export function ensureTrialStarted(db: SqliteDb, now = new Date().toISOString()): string {
  const existing = getMeta(db, META_KEYS.trialStartedOn);
  if (existing !== null && /^\d{4}-\d{2}-\d{2}$/.test(existing)) return existing;
  const startedOn = now.slice(0, 10);
  setMeta(db, META_KEYS.trialStartedOn, startedOn, now);
  return startedOn;
}

export interface LicenseEvaluationInput {
  machineId: string;
  /** The stored licence text, if the shop has activated one. */
  licenseKey: string | null;
  trialStartedOn: string;
  /** Today's business date. */
  today?: string;
  /** Vendor public key (base64). Defaults to the one embedded at build time. */
  publicKeyB64?: string;
}

/**
 * Works out what the app may do right now.
 *
 * Trial over and no licence => `readOnly`. Read-only means: look at and export
 * everything, sell nothing. That is deliberate — a shop must never lose access
 * to its own history because a licence lapsed.
 *
 * `today` should already be the later of the system clock and the highest date the
 * app has ever seen (see `currentLicense`), so winding the PC clock back extends
 * neither the trial nor a sync year.
 */
export function evaluateLicense(input: LicenseEvaluationInput): LicenseStatus {
  const today = input.today ?? todayLocal();
  const trialEndsOn = addDays(input.trialStartedOn, TRIAL_DAYS);
  const trialDaysLeft = Math.max(0, daysBetween(today, trialEndsOn));
  const base = { machineId: input.machineId, trialEndsOn, trialDaysLeft, invalidReason: null, licenseId: null };

  if (input.licenseKey === null || input.licenseKey.trim() === '') {
    const inTrial = trialDaysLeft > 0;
    return {
      ...base,
      state: inTrial ? 'trial' : 'expired',
      storeName: null,
      features: inTrial ? ['core'] : [],
      syncExpiresOn: null,
      syncActive: false,
      readOnly: !inTrial,
    };
  }

  const result = verifyLicense(input.licenseKey, { publicKeyB64: input.publicKeyB64 ?? LICENSE_PUBLIC_KEY_B64, machineId: input.machineId });
  if (!result.ok) {
    return { ...base, state: 'invalid', storeName: null, features: [], syncExpiresOn: null, syncActive: false, readOnly: true, invalidReason: result.reason };
  }
  const syncExpiresOn = result.payload.features.sync?.expires_at.slice(0, 10) ?? null;
  const syncActive = syncExpiresOn !== null && syncExpiresOn >= today;
  return {
    ...base,
    state: 'licensed',
    storeName: result.payload.store_name,
    features: syncActive ? ['core', 'sync'] : ['core'],
    syncExpiresOn,
    syncActive,
    readOnly: false,
    licenseId: result.payload.license_id,
  };
}

/** Convenience: reads the stored licence + trial state and evaluates them. */
export function currentLicense(db: SqliteDb, machineId: string, now = new Date().toISOString()): LicenseStatus {
  const real = now.slice(0, 10);
  const seen = getMeta(db, META_KEYS.maxSeenDate);
  let today = real;
  if (seen !== null && /^\d{4}-\d{2}-\d{2}$/.test(seen) && seen > real) today = seen;
  else setMeta(db, META_KEYS.maxSeenDate, real, now);
  return evaluateLicense({
    machineId,
    licenseKey: getMeta(db, META_KEYS.licenseKey),
    trialStartedOn: ensureTrialStarted(db, now),
    today,
  });
}

/** Checks pasted/loaded licence text and, if it is valid for THIS machine, stores it. */
export function activateLicense(db: SqliteDb, machineId: string, text: string, now = new Date().toISOString(), publicKeyB64: string = LICENSE_PUBLIC_KEY_B64): LicensePayload {
  const result = verifyLicense(text, { publicKeyB64, machineId });
  if (!result.ok) {
    throw new AppError('LICENSE_INVALID', `licence refused: ${result.reason}`, { messageKey: `license.error.${result.reason}` });
  }
  setMeta(db, META_KEYS.licenseKey, text.replace(/\s+/g, ''), now);
  return result.payload;
}
