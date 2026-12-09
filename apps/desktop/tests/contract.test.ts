import { describe, expect, it } from 'vitest';
import { PERMISSIONS, ERROR_CODES } from '@grocerypos/shared';
import { validatePin } from '@main/security/pin.js';
import { validatePinClientSide } from '../src/renderer/src/lib/pin-policy.js';
import ar from '../src/renderer/src/i18n/locales/ar.json';
import fr from '../src/renderer/src/i18n/locales/fr.json';
import { AUDIT_ACTIONS } from '@main/services/audit.service.js';

/**
 * Contract tests: the places where two copies of the same rule must agree.
 * Each of these has bitten real products — a translated string that only
 * exists in one language, an error code with no message, a client-side
 * validator that is kinder than the server's.
 */

type Json = { [key: string]: Json | string };

function flatten(obj: Json, prefix = ''): Set<string> {
  const out = new Set<string>();
  for (const [key, value] of Object.entries(obj)) {
    const path = prefix === '' ? key : `${prefix}.${key}`;
    if (typeof value === 'string') out.add(path);
    else for (const nested of flatten(value, path)) out.add(nested);
  }
  return out;
}

function lookup(obj: Json, path: string): string | undefined {
  let cursor: Json | string | undefined = obj;
  for (const part of path.split('.')) {
    if (typeof cursor !== 'object' || cursor === null) return undefined;
    cursor = cursor[part];
  }
  return typeof cursor === 'string' ? cursor : undefined;
}

const arKeys = flatten(ar as Json);
const frKeys = flatten(fr as Json);

describe('translations', () => {
  it('have exactly the same keys in Arabic and French', () => {
    expect([...arKeys].filter((k) => !frKeys.has(k))).toEqual([]);
    expect([...frKeys].filter((k) => !arKeys.has(k))).toEqual([]);
  });

  it('have no empty string anywhere', () => {
    for (const key of arKeys) {
      expect(lookup(ar as Json, key)?.trim(), `ar.${key}`).not.toBe('');
      expect(lookup(fr as Json, key)?.trim(), `fr.${key}`).not.toBe('');
    }
  });

  it('cover every error code the main process can return', () => {
    for (const code of ERROR_CODES) {
      const key = `errors.${code.toLowerCase()}`;
      expect(arKeys.has(key), `missing Arabic ${key}`).toBe(true);
      expect(frKeys.has(key), `missing French ${key}`).toBe(true);
    }
  });

  it('cover every audited action name', () => {
    for (const action of Object.values(AUDIT_ACTIONS)) {
      const key = `audit.actions.${action}`;
      expect(arKeys.has(key), `missing Arabic ${key}`).toBe(true);
      expect(frKeys.has(key), `missing French ${key}`).toBe(true);
    }
  });

  it('cover every role label and hint', () => {
    for (const role of ['owner', 'manager', 'cashier']) {
      expect(arKeys.has(`users.role_${role}`)).toBe(true);
      expect(arKeys.has(`users.roleHint.${role}`)).toBe(true);
      expect(frKeys.has(`users.role_${role}`)).toBe(true);
      expect(frKeys.has(`users.roleHint.${role}`)).toBe(true);
    }
  });

  it('keep the interpolation placeholders identical between languages', () => {
    const placeholders = (text: string): string[] => [...text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1] ?? '').sort();
    for (const key of arKeys) {
      const a = lookup(ar as Json, key) ?? '';
      const f = lookup(fr as Json, key) ?? '';
      expect(placeholders(a), key).toEqual(placeholders(f));
    }
  });
});

describe('PIN policy parity', () => {
  it('agrees between the main process and the renderer for every short input', () => {
    const samples = [
      '',
      '1',
      '12',
      '123',
      '1234',
      '4321',
      '1111',
      '0000',
      '999999999',
      '1397',
      '90210',
      '12a4',
      '12 4',
      '٣٤٥٦',
      '13975',
      '24680',
      '2468',
      '5678',
      '87654321',
      '13572468',
    ];
    for (const sample of samples) {
      expect(validatePinClientSide(sample), `pin "${sample}"`).toBe(validatePin(sample));
    }
  });

  it('shows a translated message for every rejection reason', () => {
    for (const key of ['pin.error.length', 'pin.error.digits_only', 'pin.error.all_same', 'pin.error.sequential']) {
      expect(arKeys.has(key), key).toBe(true);
      expect(frKeys.has(key), key).toBe(true);
    }
  });
});

describe('permission list', () => {
  it('is sorted into stable namespaces', () => {
    for (const permission of PERMISSIONS) {
      expect(permission, `"${permission}" must be namespace.action`).toMatch(/^[a-z]+\.[a-z_]+$/);
    }
  });
});

describe('message keys the main process can raise', () => {
  it('all exist in both languages (no raw key ever reaches a cashier)', async () => {
    const { readdirSync, readFileSync, statSync } = await import('node:fs');
    const { join } = await import('node:path');
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const full = join(dir, name);
        return statSync(full).isDirectory() ? walk(full) : name.endsWith('.ts') ? [full] : [];
      });
    const used = new Set<string>();
    for (const file of walk(join(__dirname, '..', 'src', 'main'))) {
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(/(?:fail\(|messageKey: )'([a-zA-Z_]+\.[a-zA-Z_.]+)'/g)) used.add(m[1] ?? '');
    }
    expect(used.size).toBeGreaterThan(30);
    const missing = [...used].filter((k) => !arKeys.has(k) || !frKeys.has(k));
    expect(missing).toEqual([]);
  });

  it('cover every import issue and warning code the importer can emit', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const text = readFileSync(join(__dirname, '..', 'src', 'main', 'services', 'import.service.ts'), 'utf8');
    const issues = new Set([...text.matchAll(/\bfail\('([a-z_]+)'/g)].map((m) => m[1] ?? ''));
    const warnings = new Set([...text.matchAll(/\bwarn\('([a-z_]+)'/g)].map((m) => m[1] ?? ''));
    expect(issues.size).toBeGreaterThan(10);
    expect(warnings.size).toBeGreaterThanOrEqual(4);
    for (const code of issues) expect(arKeys.has(`import.issue.${code}`) && frKeys.has(`import.issue.${code}`), `issue ${code}`).toBe(true);
    for (const code of warnings) expect(arKeys.has(`import.warning.${code}`) && frKeys.has(`import.warning.${code}`), `warning ${code}`).toBe(true);
  });
});
