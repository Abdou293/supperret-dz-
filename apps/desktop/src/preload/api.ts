/**
 * THE IPC CONTRACT.
 *
 * This file is the single place where the renderer and the main process agree
 * on what can be asked and what comes back. It is imported by all three
 * bundles (main, preload, renderer) and contains TYPES ONLY plus the channel
 * name list — no logic, no Node, no Electron.
 *
 * Architecture rule (§2): the renderer NEVER touches the database. It can only
 * call the channels listed here, each of which is implemented by a main-process
 * handler that re-checks permissions server-side.
 */

import type {
  AppBootstrap,
  AppSettings,
  AppUser,
  AuditEntry,
  AuthSession,
  IpcResult,
  LicenseStatus,
  Permission,
  Role,
  StoreProfile,
  SyncStatus,
} from '@grocerypos/shared';

/** A user shown on the login screen. Never carries PIN material. */
export interface LoginCandidate {
  id: string;
  name: string;
  role: string;
  locked: boolean;
}

export interface LoginRequest {
  userId: string;
  pin: string;
}

export type LoginResponse =
  | { ok: true; session: AuthSession }
  | {
      ok: false;
      reason: 'invalid_pin' | 'locked' | 'inactive' | 'not_found';
      attemptsLeft: number;
      lockedUntil: string | null;
    };

export interface FirstRunRequest {
  storeName: string;
  addressLine?: string | null;
  phone?: string | null;
  taxId?: string | null;
  receiptFooter?: string | null;
  logoDataUrl?: string | null;
  currencyLabel?: string;
  ownerName: string;
  ownerPin: string;
  settings?: Partial<AppSettings>;
}

export interface FirstRunResponse {
  store: StoreProfile;
  ownerUserId: string;
  settings: AppSettings;
}

export interface CreateUserRequest {
  name: string;
  role: Role;
  pin: string;
  grants?: Permission[];
  revoked?: Permission[];
  maxDiscountBp?: number | null;
  maxDiscountCentimes?: number | null;
}

export interface UpdateUserRequest {
  id: string;
  name?: string;
  role?: Role;
  grants?: Permission[];
  revoked?: Permission[];
  active?: boolean;
  maxDiscountBp?: number | null;
  maxDiscountCentimes?: number | null;
}

export interface AuditListRequest {
  fromIso?: string;
  toIso?: string;
  action?: string;
  actionPrefix?: string;
  userId?: string;
  entityId?: string;
  limit?: number;
  offset?: number;
}

export interface IntegrityResponse {
  ok: boolean;
  problems: string[];
  stockMismatchCount: number;
  balanceMismatchCount: number;
  foreignKeyViolationCount: number;
  durationMs: number;
}

export interface UpdateStoreRequest {
  name?: string;
  addressLine?: string | null;
  phone?: string | null;
  taxId?: string | null;
  receiptFooter?: string | null;
  logoDataUrl?: string | null;
  currencyLabel?: string;
}

/**
 * Every channel, with its request and response types.
 * Adding a channel here and forgetting the handler is a compile error, and
 * vice versa — see `assertAllChannelsHandled` in `src/main/ipc/register.ts`.
 */
export interface ApiMap {
  'app:bootstrap': { req: void; res: AppBootstrap };
  'app:integrityCheck': { req: { quick?: boolean } | void; res: IntegrityResponse };
  'app:openDataFolder': { req: void; res: { opened: boolean } };

  'settings:read': { req: void; res: AppSettings };
  'settings:write': { req: Partial<AppSettings>; res: AppSettings };

  'firstRun:complete': { req: FirstRunRequest; res: FirstRunResponse };

  'store:read': { req: void; res: StoreProfile | null };
  'store:update': { req: UpdateStoreRequest; res: StoreProfile };

  'auth:candidates': { req: void; res: LoginCandidate[] };
  'auth:login': { req: LoginRequest; res: LoginResponse };
  'auth:logout': { req: void; res: { ok: true } };
  'auth:session': { req: void; res: AuthSession | null };
  'auth:unlock': { req: { userId: string }; res: { ok: true } };

  'users:list': { req: { includeInactive?: boolean } | void; res: AppUser[] };
  'users:create': { req: CreateUserRequest; res: AppUser };
  'users:update': { req: UpdateUserRequest; res: AppUser };
  'users:changePin': { req: { userId: string; newPin: string }; res: { ok: true } };

  'audit:list': { req: AuditListRequest | void; res: AuditEntry[] };
  'audit:count': { req: Omit<AuditListRequest, 'limit' | 'offset'> | void; res: number };

  'license:status': { req: void; res: LicenseStatus };
  'sync:status': { req: void; res: SyncStatus };
}

export type Channel = keyof ApiMap;
export type RequestOf<K extends Channel> = ApiMap[K]['req'];
export type ResponseOf<K extends Channel> = ApiMap[K]['res'];

/**
 * The allow-list the preload bridge checks before forwarding anything.
 * A channel not in this array simply cannot be invoked from the renderer.
 */
export const CHANNELS = [
  'app:bootstrap',
  'app:integrityCheck',
  'app:openDataFolder',
  'settings:read',
  'settings:write',
  'firstRun:complete',
  'store:read',
  'store:update',
  'auth:candidates',
  'auth:login',
  'auth:logout',
  'auth:session',
  'auth:unlock',
  'users:list',
  'users:create',
  'users:update',
  'users:changePin',
  'audit:list',
  'audit:count',
  'license:status',
  'sync:status',
] as const satisfies readonly Channel[];

/** Events the main process pushes to the renderer (one-way). */
export const EVENTS = ['session:changed', 'sync:changed', 'license:changed', 'app:alert'] as const;
export type EventName = (typeof EVENTS)[number];

export interface EventPayloads {
  'session:changed': AuthSession | null;
  'sync:changed': SyncStatus;
  'license:changed': LicenseStatus;
  'app:alert': { level: 'info' | 'warn' | 'error'; messageKey: string; details?: Record<string, unknown> };
}

/** The object `window.api` exposes. */
export interface DesktopApi {
  invoke: <K extends Channel>(channel: K, payload?: RequestOf<K>) => Promise<IpcResult<ResponseOf<K>>>;
  on: <E extends EventName>(event: E, listener: (payload: EventPayloads[E]) => void) => () => void;
  platform: NodeJS.Platform;
  appVersion: string;
}
