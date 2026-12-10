import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppRuntime, nullPlatform, type PlatformAdapter } from '@main/app-runtime.js';
import { callHandler } from '@main/ipc/handlers.js';
import { assertAllChannelsHandled, registerIpc, type IpcMainLike } from '@main/ipc/register.js';
import { CHANNELS } from '../src/preload/api.js';

/**
 * The IPC surface is the app's security boundary, so these tests do what an
 * attacker (or a bored cashier) would: call every channel with no session, and
 * call the privileged ones as a cashier.
 */

let dir: string | null = null;
let app: AppRuntime | null = null;

function start(events: { event: string; payload: unknown }[] = []): AppRuntime {
  dir = mkdtempSync(join(tmpdir(), 'gpos-ipc-'));
  const platform: PlatformAdapter = {
    openPath: async () => true,
    saveFile: async () => ({ savedAs: null }),
    printHtml: async () => {},
    listPrinters: async () => [],
    emit: (event, payload) => {
      events.push({ event, payload });
    },
  };
  app = AppRuntime.start({ appVersion: '0.0.0-test', dataDir: dir, platform });
  return app;
}

afterEach(() => {
  app?.shutdown();
  app = null;
  if (dir !== null) rmSync(dir, { recursive: true, force: true });
  dir = null;
});

async function firstRun(runtime: AppRuntime): Promise<void> {
  const result = await callHandler(runtime, 'firstRun:complete', {
    storeName: 'بقالة النور',
    ownerName: 'عبد القادر',
    ownerPin: '1397',
  });
  expect(result.ok, JSON.stringify(result)).toBe(true);
}

async function loginAs(runtime: AppRuntime, userId: string, pin: string): Promise<void> {
  const result = await callHandler(runtime, 'auth:login', { userId, pin });
  expect(result.ok).toBe(true);
  if (result.ok) expect(result.data.ok).toBe(true);
}

describe('channel wiring', () => {
  it('has a handler for every declared channel and no extras', () => {
    expect(() => assertAllChannelsHandled()).not.toThrow();
  });

  it('registers and unregisters every channel on the ipcMain it is given', () => {
    const runtime = start();
    const registered: string[] = [];
    const removed: string[] = [];
    const fake: IpcMainLike = {
      handle: (channel) => registered.push(channel),
      removeHandler: (channel) => removed.push(channel),
    };
    const unregister = registerIpc(fake, runtime);
    expect(registered.sort()).toEqual([...CHANNELS].sort());
    unregister();
    expect(removed.sort()).toEqual([...CHANNELS].sort());
  });

  it('returns a serialized error instead of throwing for an unknown channel', async () => {
    const runtime = start();
    const result = await callHandler(runtime, 'nope:nope' as never, undefined as never);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('VALIDATION');
  });
});

describe('bootstrap before first run', () => {
  it('reports no store and starts the trial', async () => {
    const runtime = start();
    const result = await callHandler(runtime, 'app:bootstrap', undefined);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.store).toBeNull();
    expect(result.data.userCount).toBe(0);
    expect(result.data.license.state).toBe('trial');
    expect(result.data.license.trialDaysLeft).toBe(14);
    expect(result.data.license.readOnly).toBe(false);
    expect(result.data.license.machineId).not.toBe('');
  });

  it('refuses auth:candidates until the store exists', async () => {
    const runtime = start();
    const result = await callHandler(runtime, 'auth:candidates', undefined);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.messageKey).toBe('errors.first_run_required');
  });
});

describe('permission enforcement in the main process', () => {
  it('refuses every privileged channel with no session', async () => {
    const runtime = start();
    await firstRun(runtime);
    // firstRun:complete logs nobody in; the session must still be empty.
    expect(runtime.currentSession()).toBeNull();

    const privileged: [string, unknown][] = [
      ['settings:write', { language: 'fr' }],
      ['store:update', { name: 'x' }],
      ['users:list', {}],
      ['users:create', { name: 'x', role: 'cashier', pin: '2468' }],
      ['users:update', { id: 'x', name: 'y' }],
      ['audit:list', {}],
      ['audit:count', {}],
      ['app:integrityCheck', {}],
      ['app:openDataFolder', undefined],
      ['auth:unlock', { userId: 'x' }],
    ];

    for (const [channel, payload] of privileged) {
      const result = await callHandler(runtime, channel as never, payload as never);
      expect(result.ok, `${channel} should be refused`).toBe(false);
      if (!result.ok) {
        expect(['NOT_AUTHENTICATED', 'PERMISSION_DENIED'], channel).toContain(result.error.code);
      }
    }
  });

  it('allows the unauthenticated channels the login screen needs', async () => {
    const runtime = start();
    await firstRun(runtime);
    for (const channel of ['app:bootstrap', 'settings:read', 'store:read', 'auth:candidates', 'auth:session', 'license:status', 'sync:status'] as const) {
      const result = await callHandler(runtime, channel, undefined as never);
      expect(result.ok, channel).toBe(true);
    }
  });

  it('stops a cashier from doing manager and owner work', async () => {
    const runtime = start();
    await firstRun(runtime);

    const owner = await callHandler(runtime, 'auth:candidates', undefined);
    if (!owner.ok || owner.data[0] === undefined) throw new Error('no owner');
    await loginAs(runtime, owner.data[0].id, '1397');

    const created = await callHandler(runtime, 'users:create', {
      name: 'سمير',
      role: 'cashier',
      pin: '2468',
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    await loginAs(runtime, created.data.id, '2468');
    expect(runtime.currentSession()?.role).toBe('cashier');

    for (const [channel, payload] of [
      ['users:create', { name: 'آخر', role: 'cashier', pin: '3579' }],
      ['users:list', {}],
      ['audit:list', {}],
      ['settings:write', { language: 'fr' }],
      ['store:update', { name: 'x' }],
      ['auth:unlock', { userId: created.data.id }],
    ] as [string, unknown][]) {
      const result = await callHandler(runtime, channel as never, payload as never);
      expect(result.ok, `cashier must not reach ${channel}`).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('PERMISSION_DENIED');
    }

    // ...but a cashier may read settings and change their OWN pin.
    expect((await callHandler(runtime, 'settings:read', undefined)).ok).toBe(true);
    const ownPin = await callHandler(runtime, 'users:changePin', {
      userId: created.data.id,
      newPin: '9753',
    });
    expect(ownPin.ok).toBe(true);

    // ...and not somebody else's.
    const otherPin = await callHandler(runtime, 'users:changePin', {
      userId: owner.data[0].id,
      newPin: '9753',
    });
    expect(otherPin.ok).toBe(false);
  });

  it('lets the owner through the same channels', async () => {
    const runtime = start();
    await firstRun(runtime);
    const candidates = await callHandler(runtime, 'auth:candidates', undefined);
    if (!candidates.ok || candidates.data[0] === undefined) throw new Error('no owner');
    await loginAs(runtime, candidates.data[0].id, '1397');

    for (const [channel, payload] of [
      ['users:list', {}],
      ['audit:list', {}],
      ['audit:count', {}],
      ['settings:write', { language: 'fr' }],
      ['app:integrityCheck', { quick: true }],
      ['app:openDataFolder', undefined],
    ] as [string, unknown][]) {
      const result = await callHandler(runtime, channel as never, payload as never);
      expect(result.ok, `owner must reach ${channel}`).toBe(true);
    }
  });
});

describe('session handling', () => {
  it('keeps the session in the main process and announces changes', async () => {
    const events: { event: string; payload: unknown }[] = [];
    const runtime = start(events);
    await firstRun(runtime);

    const candidates = await callHandler(runtime, 'auth:candidates', undefined);
    if (!candidates.ok || candidates.data[0] === undefined) throw new Error('no owner');

    await loginAs(runtime, candidates.data[0].id, '1397');
    expect(events.some((e) => e.event === 'session:changed' && e.payload !== null)).toBe(true);

    const session = await callHandler(runtime, 'auth:session', undefined);
    expect(session.ok).toBe(true);
    if (session.ok) expect(session.data?.role).toBe('owner');

    await callHandler(runtime, 'auth:logout', undefined);
    expect(runtime.currentSession()).toBeNull();
    const after = await callHandler(runtime, 'auth:session', undefined);
    if (after.ok) expect(after.data).toBeNull();
  });

  it('does not log in on a wrong PIN', async () => {
    const runtime = start();
    await firstRun(runtime);
    const candidates = await callHandler(runtime, 'auth:candidates', undefined);
    if (!candidates.ok || candidates.data[0] === undefined) throw new Error('no owner');

    const result = await callHandler(runtime, 'auth:login', { userId: candidates.data[0].id, pin: '9999' });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.ok).toBe(false);
    expect(runtime.currentSession()).toBeNull();
  });
});

describe('first run through IPC', () => {
  it('cannot be run twice', async () => {
    const runtime = start();
    await firstRun(runtime);
    const again = await callHandler(runtime, 'firstRun:complete', {
      storeName: 'أخرى',
      ownerName: 'مالك',
      ownerPin: '1397',
    });
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.error.messageKey).toBe('firstRun.error.alreadyDone');
  });

  it('turns a PIN policy violation into a translatable message key', async () => {
    const runtime = start();
    const result = await callHandler(runtime, 'firstRun:complete', {
      storeName: 'بقالة',
      ownerName: 'مالك',
      ownerPin: '1234',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.messageKey).toBe('pin.error.sequential');
  });
});

describe('runtime lifecycle', () => {
  it('survives a restart on the same data directory and keeps the device id', async () => {
    const runtime = start();
    await firstRun(runtime);
    const deviceId = runtime.ctx.deviceId;
    const dataDir = runtime.paths.dataDir;
    runtime.shutdown();

    const again = AppRuntime.start({ appVersion: '0.0.0-test', dataDir, platform: nullPlatform() });
    app = again;
    expect(again.ctx.deviceId).toBe(deviceId);
    const bootstrap = await callHandler(again, 'app:bootstrap', undefined);
    expect(bootstrap.ok).toBe(true);
    if (bootstrap.ok) {
      expect(bootstrap.data.store?.name).toBe('بقالة النور');
      expect(bootstrap.data.userCount).toBe(1);
    }
  });

  it('reports a healthy database after a clean start', async () => {
    const runtime = start();
    await firstRun(runtime);
    const candidates = await callHandler(runtime, 'auth:candidates', undefined);
    if (!candidates.ok || candidates.data[0] === undefined) throw new Error('no owner');
    await loginAs(runtime, candidates.data[0].id, '1397');

    const result = await callHandler(runtime, 'app:integrityCheck', { quick: false });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.ok).toBe(true);
      expect(result.data.problems).toEqual([]);
    }
  });
});
