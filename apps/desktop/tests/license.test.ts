import { describe, expect, it } from 'vitest';
import { encodeLicense, toBase64Url } from '@grocerypos/shared';
import { createKeyPair, issueLicense, IssueError, checkLicense } from '../../../tools/license-generator/src/core.js';
import { verifyLicense } from '@main/security/license-verify.js';
import { activateLicense, evaluateLicense } from '@main/services/license.service.js';
import { currentLicense } from '@main/services/license.service.js';
import { META_KEYS, setMeta } from '@main/services/meta.service.js';
import { makeTestDb } from './helpers/db.js';

const MACHINE = '7KQX4-H9MRT-CVFD3-PWNJ6-XGTY7';
const OTHER = 'ABCDE-FGHJK-LMNPQ-RSTUV-WXYZ2';
const NOW = new Date('2026-12-01T10:00:00.000Z');
const pair = createKeyPair();
const issue = (extra: Partial<Parameters<typeof issueLicense>[0]> = {}) =>
  issueLicense({ privatePem: pair.privatePem, storeName: 'محل الأمل', ownerRef: 'OWN-1', machineId: MACHINE, syncExpiresOn: '2027-12-01', now: NOW, ...extra }).text;
const evalAt = (text: string | null, today: string, machine = MACHINE, key = pair.publicB64) =>
  evaluateLicense({ machineId: machine, licenseKey: text, trialStartedOn: '2026-12-01', today, publicKeyB64: key });

describe('licence verification (offline, Ed25519)', () => {
  it('accepts a valid licence for this machine, whatever the case and separators', () => {
    const text = issue();
    expect(verifyLicense(text, { publicKeyB64: pair.publicB64, machineId: MACHINE }).ok).toBe(true);
    expect(verifyLicense(text, { publicKeyB64: pair.publicB64, machineId: MACHINE.toLowerCase().replace(/-/g, ' ') }).ok).toBe(true);
    const s = evalAt(text, '2026-12-05');
    expect(s).toMatchObject({ state: 'licensed', readOnly: false, storeName: 'محل الأمل', syncActive: true, syncExpiresOn: '2027-12-01' });
  });

  it('rejects one changed character (signature)', () => {
    const text = issue().replace(/\s+/g, '');
    const [p, body, sig] = text.split('.') as [string, string, string];
    const flipped = body.slice(0, 20) + (body[20] === 'A' ? 'B' : 'A') + body.slice(21);
    const r = verifyLicense(`${p}.${flipped}.${sig}`, { publicKeyB64: pair.publicB64, machineId: MACHINE });
    expect(r).toEqual({ ok: false, reason: expect.stringMatching(/signature|format/) });
    expect(evalAt(`${p}.${flipped}.${sig}`, '2026-12-05')).toMatchObject({ state: 'invalid', readOnly: true });
  });

  it('rejects a licence signed by a different key pair', () => {
    const other = createKeyPair();
    const text = issue({ privatePem: other.privatePem });
    expect(verifyLicense(text, { publicKeyB64: pair.publicB64, machineId: MACHINE })).toEqual({ ok: false, reason: 'signature' });
  });

  it('rejects a correct licence on a different machine', () => {
    const s = evalAt(issue(), '2026-12-05', OTHER);
    expect(s).toMatchObject({ state: 'invalid', invalidReason: 'machine', readOnly: true });
  });

  it('sync past its date: licensed, sync off', () => {
    const s = evalAt(issue({ syncExpiresOn: '2026-12-10' }), '2026-12-20');
    expect(s).toMatchObject({ state: 'licensed', syncActive: false, readOnly: false });
    expect(s.features).toEqual(['core']);
  });

  it('a core-only licence has no sync', () => {
    expect(evalAt(issue({ syncExpiresOn: null }), '2026-12-05')).toMatchObject({ state: 'licensed', syncActive: false, syncExpiresOn: null });
  });

  it('survives garbage without crashing', () => {
    for (const junk of ['GPOS1', 'GPOS1..', 'GPOS1.abc.def', 'hello', '   ', 'GPOS2.a.b', 'GPOS1.' + toBase64Url(new Uint8Array(10)) + '.' + toBase64Url(new Uint8Array(64)), 'x'.repeat(30_000)]) {
      const r = verifyLicense(junk, { publicKeyB64: pair.publicB64, machineId: MACHINE });
      expect(r.ok).toBe(false);
    }
    expect(encodeLicense('{}', new Uint8Array(64))).toMatch(/^GPOS1\./);
  });

  it('refuses everything when no public key is embedded yet', () => {
    expect(verifyLicense(issue(), { publicKeyB64: '', machineId: MACHINE })).toEqual({ ok: false, reason: 'no_public_key' });
  });

  it('trial: day 1 and 13 are trial, day 15 is read-only', () => {
    expect(evalAt(null, '2026-12-02')).toMatchObject({ state: 'trial', readOnly: false });
    expect(evalAt(null, '2026-12-14')).toMatchObject({ state: 'trial', readOnly: false });
    expect(evalAt(null, '2026-12-16')).toMatchObject({ state: 'expired', readOnly: true });
  });
});

describe('licence activation and clock rollback', () => {
  it('activates a valid licence, refuses a bad one without storing it', () => {
    const t = makeTestDb({});
    try {
      expect(() => activateLicense(t.db, MACHINE, 'nonsense', NOW.toISOString(), pair.publicB64)).toThrow();
      expect(t.db.prepare('SELECT COUNT(*) c FROM app_meta WHERE key = ?').get(META_KEYS.licenseKey)).toEqual({ c: 0 });
      const payload = activateLicense(t.db, MACHINE, issue(), NOW.toISOString(), pair.publicB64);
      expect(payload.store_name).toBe('محل الأمل');
      expect(t.db.prepare('SELECT COUNT(*) c FROM app_meta WHERE key = ?').get(META_KEYS.licenseKey)).toEqual({ c: 1 });
    } finally {
      t.cleanup();
    }
  });

  it('winding the clock back does not extend the trial', () => {
    const t = makeTestDb({});
    try {
      setMeta(t.db, META_KEYS.trialStartedOn, '2026-12-01', NOW.toISOString());
      expect(currentLicense(t.db, MACHINE, '2026-12-20T10:00:00.000Z').state).toBe('expired');
      // the user sets the PC clock back to day 3
      expect(currentLicense(t.db, MACHINE, '2026-12-03T10:00:00.000Z')).toMatchObject({ state: 'expired', readOnly: true });
    } finally {
      t.cleanup();
    }
  });
});

describe('generator', () => {
  it('refuses mistakes before the shopkeeper finds them', () => {
    const base = { privatePem: pair.privatePem, storeName: 'x', ownerRef: 'O', machineId: MACHINE, now: NOW };
    expect(() => issueLicense({ ...base, storeName: ' ' })).toThrow(IssueError);
    expect(() => issueLicense({ ...base, machineId: 'SHORT' })).toThrow(IssueError);
    expect(() => issueLicense({ ...base, syncExpiresOn: '2026-01-01' })).toThrow(IssueError);
    expect(() => issueLicense({ ...base, syncExpiresOn: 'soon' })).toThrow(IssueError);
    expect(checkLicense(issue(), pair.publicB64)?.owner_ref).toBe('OWN-1');
    expect(checkLicense(issue(), createKeyPair().publicB64)).toBeNull();
  });
});
