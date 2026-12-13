import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { createKeyPair, signUpdate } from '../../../tools/license-generator/src/core.js';
import { isNewer, verifyUpdateManifest } from '@main/security/update-verify.js';
import { checkUpdate } from '@main/services/update.service.js';
import { buildDiagnostics } from '@main/services/diagnostics.service.js';
import { enrollDevice } from '@main/services/sync.service.js';
import { makeCatalogFixture } from './helpers/catalog.js';
import { FakeCloud } from './helpers/fake-cloud.js';

const dirs: string[] = [];
afterEach(() => { while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true }); });

function usb(installerBytes = Buffer.from('MZ-fake-installer'), over: Partial<{ version: string; fileName: string }> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'gpos-usb-')); dirs.push(dir);
  const pair = createKeyPair();
  const fileName = over.fileName ?? 'GroceryPOS-Setup-1.2.0.exe';
  writeFileSync(join(dir, fileName), installerBytes);
  const manifest = signUpdate({ privatePem: pair.privatePem, version: over.version ?? '1.2.0', fileName, sha256: createHash('sha256').update(installerBytes).digest('hex'), size: installerBytes.length, notes: 'fixes' });
  writeFileSync(join(dir, 'update.manifest'), manifest);
  return { dir, pair, manifest, path: join(dir, 'update.manifest') };
}

describe('offline update', () => {
  it('accepts a signed, newer, intact installer', async () => {
    const u = usb();
    const r = await checkUpdate(u.path, '1.0.0', u.pair.publicB64);
    expect(r).toMatchObject({ ok: true, version: '1.2.0', notes: 'fixes' });
  });
  it('refuses a manifest signed by someone else', async () => {
    const u = usb();
    expect(await checkUpdate(u.path, '1.0.0', createKeyPair().publicB64)).toEqual({ ok: false, reason: 'signature' });
  });
  it('refuses a swapped installer (hash) or a truncated one (size)', async () => {
    const u = usb();
    writeFileSync(join(u.dir, 'GroceryPOS-Setup-1.2.0.exe'), Buffer.from('MZ-fake-installeX'));
    expect(await checkUpdate(u.path, '1.0.0', u.pair.publicB64)).toEqual({ ok: false, reason: 'hash' });
    writeFileSync(join(u.dir, 'GroceryPOS-Setup-1.2.0.exe'), Buffer.from('MZ'));
    expect(await checkUpdate(u.path, '1.0.0', u.pair.publicB64)).toEqual({ ok: false, reason: 'size' });
  });
  it('refuses same or older versions (no downgrade) and a missing installer', async () => {
    const u = usb();
    expect(await checkUpdate(u.path, '1.2.0', u.pair.publicB64)).toEqual({ ok: false, reason: 'not_newer' });
    expect(await checkUpdate(u.path, '2.0.0', u.pair.publicB64)).toEqual({ ok: false, reason: 'not_newer' });
    rmSync(join(u.dir, 'GroceryPOS-Setup-1.2.0.exe'));
    expect(await checkUpdate(u.path, '1.0.0', u.pair.publicB64)).toEqual({ ok: false, reason: 'file_missing' });
  });
  it('refuses a tampered manifest, garbage, and an empty (unconfigured) public key', () => {
    const u = usb();
    const [h, , s] = u.manifest.split('.') as [string, string, string];
    const evil = Buffer.from(JSON.stringify({ v: 1, version: '9.9.9', file_name: 'evil.exe', sha256: 'a'.repeat(64), size: 1, issued_at: 'x' })).toString('base64url');
    expect(verifyUpdateManifest(`${h}.${evil}.${s}`, u.pair.publicB64, '1.0.0')).toEqual({ ok: false, reason: 'signature' });
    expect(verifyUpdateManifest('hello', u.pair.publicB64, '1.0.0')).toEqual({ ok: false, reason: 'format' });
    expect(verifyUpdateManifest(u.manifest, '', '1.0.0')).toEqual({ ok: false, reason: 'no_public_key' });
  });
  it('the signer itself refuses path tricks and non-exe names', () => {
    const pair = createKeyPair();
    for (const fileName of ['../evil.exe', 'a/b.exe', 'setup.bat', 'x.exe.txt']) expect(() => signUpdate({ privatePem: pair.privatePem, version: '1.0.1', fileName, sha256: 'a'.repeat(64), size: 1 })).toThrow();
  });
  it('compares versions numerically, ignoring a -dev suffix of the running app', () => {
    expect(isNewer('1.10.0', '1.9.9')).toBe(true);
    expect(isNewer('1.0.1', '1.0.0-dev')).toBe(true);
    expect(isNewer('1.0.0', '1.0.0')).toBe(false);
    expect(isNewer('nonsense', '1.0.0')).toBe(false);
  });
});

describe('diagnostics bundle', () => {
  it('reports health, and leaks no PIN, token, licence or customer data', async () => {
    const f = makeCatalogFixture();
    try {
      const cloud = new FakeCloud(); cloud.issueCode('NEW-0001-AAAA', null);
      await enrollDevice(f.t.ctx, cloud.transport(), 'NEW-0001-AAAA', 'M');
      const text = buildDiagnostics(f.t.ctx, { machineId: 'AAAAA-BBBBB-CCCCC-DDDDD-EEEEE', licenseState: 'trial' });
      const b = JSON.parse(text) as { database: { integrity_ok: boolean; schema_version: number }; sync: { enrolled: boolean }; app: { version: string } };
      expect(b.database.integrity_ok).toBe(true);
      expect(b.database.schema_version).toBeGreaterThanOrEqual(4);
      expect(b.sync.enrolled).toBe(true);
      expect(text).not.toContain('tok-');            // the store token
      expect(text).not.toMatch(/pin_hash|pin_salt/);
      expect(text).not.toContain('عبد القادر');       // the owner's name (customer-side data)
    } finally { f.t.cleanup(); }
  });
});
