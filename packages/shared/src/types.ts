/**
 * Domain types shared by the main process, the renderer and the cloud.
 * These mirror the SQLite rows but use `camelCase` and real TypeScript types
 * (SQLite has no booleans: the mapping layer converts 0/1 here).
 */

import type { Role, Permission } from './permissions.js';
import type { Timestamp } from './time.js';
import type { UnitCode } from './quantity.js';

/** Columns every synced table carries (global data rules, §3). */
export interface BaseRow {
  /** UUID v7 primary key. */
  id: string;
  /** Owning store. Present on every row so the cloud can enforce RLS. */
  storeId: string;
  /** The installation that created the row. */
  deviceId: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  /** Soft delete. `null` means live. Append-only tables never set this. */
  deletedAt: Timestamp | null;
}

export const LANGUAGES = ['ar', 'fr'] as const;
export type Language = (typeof LANGUAGES)[number];

/** Text direction implied by a language. */
export function directionOf(language: Language): 'rtl' | 'ltr' {
  return language === 'ar' ? 'rtl' : 'ltr';
}

export const PAPER_WIDTHS = [58, 80] as const;
export type PaperWidth = (typeof PAPER_WIDTHS)[number];

export type ThemeMode = 'light' | 'dark' | 'system';

/** The shop's identity, printed on every receipt. */
export interface StoreProfile {
  id: string;
  name: string;
  addressLine: string | null;
  phone: string | null;
  taxId: string | null;
  /** Free text printed under the total. */
  receiptFooter: string | null;
  /** Logo as a data URL (kept small; receipts are 58/80 mm). */
  logoDataUrl: string | null;
  currencyLabel: string;
  createdAt: Timestamp;
}

/** A till user. The PIN itself is never part of this type. */
export interface AppUser {
  id: string;
  storeId: string;
  name: string;
  role: Role;
  /** Extra permissions beyond the role. */
  grants: Permission[];
  /** Permissions removed from this user even though the role has them. */
  revoked: Permission[];
  active: boolean;
  maxDiscountBp: number | null;
  maxDiscountCentimes: number | null;
  lastLoginAt: Timestamp | null;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

/** Who is logged in at the till right now. */
export interface AuthSession {
  userId: string;
  userName: string;
  role: Role;
  /** Effective permissions (role + grants - revoked), resolved once at login. */
  permissions: Permission[];
  maxDiscountBp: number;
  maxDiscountCentimes: number;
  loginAt: Timestamp;
}

/** Sensitive actions recorded for the owner, append-only. */
export interface AuditEntry {
  id: string;
  storeId: string;
  deviceId: string;
  userId: string | null;
  userName: string | null;
  /** Machine-readable action, e.g. `sale.void` or `auth.login_failed`. */
  action: string;
  /** Table the action touched, when relevant. */
  entityTable: string | null;
  entityId: string | null;
  /** Reason the user typed, when the action demands one. */
  reason: string | null;
  /** JSON snapshot of what changed (old/new). */
  metadata: Record<string, unknown> | null;
  createdAt: Timestamp;
}

/** App-wide settings; stored as one key/value row per entry. */
export interface AppSettings {
  language: Language;
  digits: 'western' | 'arabic';
  theme: ThemeMode;
  paperWidth: PaperWidth;
  printerName: string | null;
  openDrawerEnabled: boolean;
  /** Business day start hour, for reports. */
  dayStartHour: number;
  /** Cash rounding step in centimes; 0 disables it. */
  cashRoundingCentimes: number;
  /** Weighted-barcode prefix (EAN-13 first digit(s)), e.g. '2'. */
  weighedBarcodePrefix: string;
  /** Alert window for expiring batches, in days. */
  expiryWarningDays: number;
  /** Keep this many automatic local backups. */
  backupKeepCount: number;
  firstRunCompleted: boolean;
  demoMode: boolean;
}

/** What the licence allows right now. */
export interface LicenseStatus {
  state: 'licensed' | 'trial' | 'expired' | 'invalid' | 'none';
  machineId: string;
  storeName: string | null;
  features: string[];
  /** Day the trial ends, when `state === 'trial'`. */
  trialEndsOn: string | null;
  trialDaysLeft: number | null;
  /** Expiry of the paid sync add-on. */
  syncExpiresOn: string | null;
  syncActive: boolean;
  /** True when selling is blocked (trial over, no licence). */
  readOnly: boolean;
}

/** Status line shown in the desktop header. */
export interface SyncStatus {
  enabled: boolean;
  lastSyncAt: Timestamp | null;
  pendingCount: number;
  failedCount: number;
  lastError: string | null;
  syncing: boolean;
}

/** Everything the renderer needs on start-up, fetched in one IPC call. */
export interface AppBootstrap {
  appVersion: string;
  deviceId: string;
  store: StoreProfile | null;
  settings: AppSettings;
  license: LicenseStatus;
  userCount: number;
  dbPath: string;
  dataDir: string;
}

/** A product as the till sees it. */
export interface Product {
  id: string;
  storeId: string;
  sku: string | null;
  nameAr: string;
  nameFr: string | null;
  categoryId: string | null;
  unit: UnitCode;
  unitsPerPack: number;
  costCentimes: number;
  avgCostCentimes: number;
  priceCentimes: number;
  wholesalePriceCentimes: number | null;
  taxBp: number;
  minStockThousandths: number;
  trackStock: boolean;
  active: boolean;
  imagePath: string | null;
  barcodes: string[];
  /** Cached quantity, always rebuildable from `stock_movements`. */
  stockThousandths: number;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

/** Why stock moved. Append-only ledger (§3). */
export const MOVEMENT_TYPES = [
  'opening',
  'purchase_in',
  'sale_out',
  'return_in',
  'adjustment',
  'waste',
  'transfer_out',
  'transfer_in',
] as const;
export type MovementType = (typeof MOVEMENT_TYPES)[number];

/** Movement types that increase stock. */
export const INBOUND_MOVEMENTS: readonly MovementType[] = [
  'opening',
  'purchase_in',
  'return_in',
  'transfer_in',
];

/** The sign a movement type applies to the quantity. */
export function movementSign(type: MovementType): 1 | -1 {
  if (INBOUND_MOVEMENTS.includes(type)) return 1;
  if (type === 'adjustment') return 1; // adjustments carry their own sign
  return -1;
}
