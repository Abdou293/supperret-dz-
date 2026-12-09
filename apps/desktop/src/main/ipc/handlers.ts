import { AppError, type IpcResult } from '@grocerypos/shared';
import { serializeError } from '@grocerypos/shared';
import { checkIntegrity } from '../db/integrity.js';
import { readSettings, writeSettings } from '../services/settings.service.js';
import { completeFirstRun, readStore, updateStore } from '../services/store.service.js';
import { login, logout, loginCandidates, requirePermission, unlockUser } from '../services/auth.service.js';
import { changePin, createUser, listUsers, updateUser } from '../services/users.service.js';
import { countAudit, listAudit, AUDIT_ACTIONS, writeAudit } from '../services/audit.service.js';
import type { AppRuntime } from '../app-runtime.js';
import type { Channel, RequestOf, ResponseOf } from '../../preload/api.js';

/**
 * The IPC handlers.
 *
 * Two rules, enforced for every channel:
 *  1. PERMISSIONS ARE CHECKED HERE. The renderer hides buttons as a courtesy;
 *     this is the real gate, and it reads the session the main process holds,
 *     not anything the renderer sent.
 *  2. NOTHING THROWS ACROSS IPC. Every handler's result is wrapped into
 *     `{ ok, data } | { ok, error }` by `register.ts`, so a failure arrives in
 *     the UI as an Arabic message instead of an unhandled rejection.
 */

export type Handler<K extends Channel> = (
  app: AppRuntime,
  payload: RequestOf<K>,
) => ResponseOf<K> | Promise<ResponseOf<K>>;

export type HandlerMap = { [K in Channel]: Handler<K> };

export const handlers: HandlerMap = {
  'app:bootstrap': (app) => app.bootstrap(),

  'app:integrityCheck': (app, payload) => {
    requirePermission(app.currentSession(), 'settings.view');
    const report = checkIntegrity(app.db, { quick: payload?.quick ?? false });
    return {
      ok: report.ok,
      problems: report.problems,
      stockMismatchCount: report.stockMismatches.length,
      balanceMismatchCount: report.balanceMismatches.length,
      foreignKeyViolationCount: report.foreignKeyViolations.length,
      durationMs: report.durationMs,
    };
  },

  'app:openDataFolder': async (app) => {
    requirePermission(app.currentSession(), 'settings.view');
    return { opened: await app.platform.openPath(app.paths.dataDir) };
  },

  'settings:read': (app) => readSettings(app.db),

  'settings:write': (app, patch) => {
    const session = requirePermission(app.currentSession(), 'settings.edit');
    const before = readSettings(app.db);
    const after = writeSettings(app.db, patch, app.ctx.now());
    if (app.ctx.storeId !== null) {
      const changed: Record<string, { from: unknown; to: unknown }> = {};
      for (const key of Object.keys(patch) as (keyof typeof after)[]) {
        if (before[key] !== after[key]) changed[String(key)] = { from: before[key], to: after[key] };
      }
      if (Object.keys(changed).length > 0) {
        writeAudit(app.ctx, {
          action: AUDIT_ACTIONS.settingsChanged,
          userId: session.userId,
          userName: session.userName,
          metadata: changed,
        });
      }
    }
    return after;
  },

  'firstRun:complete': (app, input) => {
    if (readStore(app.db) !== null) {
      throw new AppError('CONFLICT', 'first run already completed', { messageKey: 'firstRun.error.alreadyDone' });
    }
    const result = completeFirstRun(app.ctx, input);
    app.platform.emit('license:changed', app.licenseStatus());
    return result;
  },

  'store:read': (app) => readStore(app.db),

  'store:update': (app, input) => {
    const session = requirePermission(app.currentSession(), 'settings.edit');
    return updateStore(app.ctx, input, { id: session.userId, name: session.userName });
  },

  'auth:candidates': (app) => {
    app.requireStore();
    return loginCandidates(app.ctx);
  },

  'auth:login': (app, input) => {
    app.requireStore();
    const result = login(app.ctx, input);
    if (result.ok) {
      app.setSession(result.session);
      return { ok: true, session: result.session };
    }
    return {
      ok: false,
      reason: result.reason,
      attemptsLeft: result.attemptsLeft,
      lockedUntil: result.lockedUntil,
    };
  },

  'auth:logout': (app) => {
    logout(app.ctx, app.currentSession());
    app.setSession(null);
    return { ok: true };
  },

  'auth:session': (app) => app.currentSession(),

  'auth:unlock': (app, input) => {
    const session = requirePermission(app.currentSession(), 'user.manage');
    unlockUser(app.ctx, input.userId, session);
    return { ok: true };
  },

  'users:list': (app, payload) => {
    requirePermission(app.currentSession(), 'user.view');
    return listUsers(app.db, app.requireStore(), { includeInactive: payload?.includeInactive ?? false });
  },

  'users:create': (app, input) => {
    const session = requirePermission(app.currentSession(), 'user.manage');
    return createUser(app.ctx, { ...input, actorUserId: session.userId, actorUserName: session.userName });
  },

  'users:update': (app, input) => {
    const session = requirePermission(app.currentSession(), 'user.manage');
    return updateUser(app.ctx, { ...input, actorUserId: session.userId, actorUserName: session.userName });
  },

  'users:changePin': (app, input) => {
    const session = app.currentSession();
    // A user may always change their OWN PIN; changing someone else's needs user.manage.
    if (session === null || session.userId !== input.userId) {
      requirePermission(session, 'user.manage');
    }
    changePin(app.ctx, {
      userId: input.userId,
      newPin: input.newPin,
      actorUserId: session?.userId ?? null,
      actorUserName: session?.userName ?? null,
    });
    return { ok: true };
  },

  'audit:list': (app, query) => {
    requirePermission(app.currentSession(), 'report.audit');
    return listAudit(app.db, app.requireStore(), query ?? {});
  },

  'audit:count': (app, query) => {
    requirePermission(app.currentSession(), 'report.audit');
    return countAudit(app.db, app.requireStore(), query ?? {});
  },

  'license:status': (app) => app.licenseStatus(),

  'sync:status': (app) => app.syncStatus(),
};

/** Runs a handler and wraps the outcome for the wire. Never throws. */
export async function callHandler<K extends Channel>(
  app: AppRuntime,
  channel: K,
  payload: RequestOf<K>,
): Promise<IpcResult<ResponseOf<K>>> {
  const handler = handlers[channel] as Handler<K> | undefined;
  if (handler === undefined) {
    return {
      ok: false,
      error: {
        code: 'VALIDATION',
        messageKey: 'errors.unknown_channel',
        message: `no handler for channel "${String(channel)}"`,
      },
    };
  }
  try {
    const data = await handler(app, payload);
    return { ok: true, data };
  } catch (error) {
    const serialized = serializeError(error);
    const level = serialized.code === 'PERMISSION_DENIED' || serialized.code === 'VALIDATION' ? 'warn' : 'error';
    app.log[level](`ipc ${String(channel)} failed`, { code: serialized.code, message: serialized.message });
    return { ok: false, error: serialized };
  }
}
