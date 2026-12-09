import type { LicenseStatus } from '@grocerypos/shared';
import { addDays, daysBetween, todayLocal } from '@grocerypos/shared';
import type { SqliteDb } from '../db/connection.js';
import { getMeta, META_KEYS, setMeta } from './meta.service.js';

/**
 * Licensing — trial handling.
 *
 * P1-M1 ships the trial clock and the read-only fallback, because the app
 * needs a `LicenseStatus` from its very first launch. The Ed25519 signature
 * check, the licence file format and the key generator arrive in P1-M7; this
 * module is where they plug in (`verifyLicenseKey`).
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
  /** The stored licence key text, if the shop has pasted one. */
  licenseKey: string | null;
  trialStartedOn: string;
  /** Today's business date. */
  today?: string;
}

/**
 * Works out what the app may do right now.
 *
 * Trial over and no licence => `readOnly`. Read-only means: look at and export
 * everything, sell nothing. That is deliberate — a shop must never lose access
 * to its own history because a licence lapsed.
 */
export function evaluateLicense(input: LicenseEvaluationInput): LicenseStatus {
  const today = input.today ?? todayLocal();
  const trialEndsOn = addDays(input.trialStartedOn, TRIAL_DAYS);
  const trialDaysLeft = Math.max(0, daysBetween(today, trialEndsOn));

  if (input.licenseKey === null || input.licenseKey.trim() === '') {
    const inTrial = trialDaysLeft > 0;
    return {
      state: inTrial ? 'trial' : 'expired',
      machineId: input.machineId,
      storeName: null,
      features: inTrial ? ['core'] : [],
      trialEndsOn,
      trialDaysLeft,
      syncExpiresOn: null,
      syncActive: false,
      readOnly: !inTrial,
    };
  }

  // P1-M7 replaces this with the Ed25519 verification of the signed licence.
  return {
    state: 'invalid',
    machineId: input.machineId,
    storeName: null,
    features: [],
    trialEndsOn,
    trialDaysLeft,
    syncExpiresOn: null,
    syncActive: false,
    readOnly: true,
  };
}

/** Convenience: reads the stored licence + trial state and evaluates them. */
export function currentLicense(db: SqliteDb, machineId: string, now = new Date().toISOString()): LicenseStatus {
  return evaluateLicense({
    machineId,
    licenseKey: getMeta(db, META_KEYS.licenseKey),
    trialStartedOn: ensureTrialStarted(db, now),
    today: now.slice(0, 10),
  });
}
