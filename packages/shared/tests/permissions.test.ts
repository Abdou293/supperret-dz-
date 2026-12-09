import { describe, expect, it } from 'vitest';
import {
  AUDITED_PERMISSIONS,
  DEFAULT_ROLE_LIMITS,
  hasPermission,
  isRole,
  permissionsForRole,
  PERMISSIONS,
  ROLES,
  ROLE_PERMISSIONS,
} from '../src/permissions.js';

describe('role matrix', () => {
  it('gives the owner every permission', () => {
    expect(ROLE_PERMISSIONS.owner).toHaveLength(PERMISSIONS.length);
    for (const p of PERMISSIONS) expect(hasPermission('owner', p)).toBe(true);
  });

  it('lets a cashier sell but not void, discount, reprice or see profit', () => {
    expect(hasPermission('cashier', 'pos.sell')).toBe(true);
    expect(hasPermission('cashier', 'pos.void_sale')).toBe(false);
    expect(hasPermission('cashier', 'pos.discount_line')).toBe(false);
    expect(hasPermission('cashier', 'pos.discount_total')).toBe(false);
    expect(hasPermission('cashier', 'product.edit_price')).toBe(false);
    expect(hasPermission('cashier', 'product.view_cost')).toBe(false);
    expect(hasPermission('cashier', 'report.profit')).toBe(false);
    expect(hasPermission('cashier', 'stock.adjust')).toBe(false);
    expect(hasPermission('cashier', 'user.manage')).toBe(false);
    expect(hasPermission('cashier', 'settings.edit')).toBe(false);
  });

  it('lets a manager run the shop but not profit reports, users or licences', () => {
    expect(hasPermission('manager', 'pos.void_sale')).toBe(true);
    expect(hasPermission('manager', 'stock.receive')).toBe(true);
    expect(hasPermission('manager', 'report.profit')).toBe(false);
    expect(hasPermission('manager', 'user.manage')).toBe(false);
    expect(hasPermission('manager', 'license.manage')).toBe(false);
    expect(hasPermission('manager', 'backup.restore')).toBe(false);
    expect(hasPermission('manager', 'report.audit')).toBe(false);
  });

  it('is a strict hierarchy: cashier ⊂ manager ⊂ owner', () => {
    for (const p of permissionsForRole('cashier')) {
      expect(hasPermission('manager', p)).toBe(true);
    }
    for (const p of permissionsForRole('manager')) {
      expect(hasPermission('owner', p)).toBe(true);
    }
  });
});

describe('per-user grants and revocations', () => {
  it('honours an extra grant', () => {
    expect(hasPermission('cashier', 'pos.discount_line', ['pos.discount_line'])).toBe(true);
  });

  it('revocation beats both the role and an extra grant', () => {
    expect(hasPermission('owner', 'pos.void_sale', [], ['pos.void_sale'])).toBe(false);
    expect(hasPermission('cashier', 'pos.discount_line', ['pos.discount_line'], ['pos.discount_line'])).toBe(false);
  });
});

describe('metadata', () => {
  it('recognises the three roles only', () => {
    for (const r of ROLES) expect(isRole(r)).toBe(true);
    expect(isRole('admin')).toBe(false);
    expect(isRole(undefined)).toBe(false);
  });

  it('gives a cashier no discount budget by default', () => {
    expect(DEFAULT_ROLE_LIMITS.cashier.maxDiscountBp).toBe(0);
    expect(DEFAULT_ROLE_LIMITS.manager.maxDiscountBp).toBeGreaterThan(0);
    expect(DEFAULT_ROLE_LIMITS.owner.maxDiscountBp).toBe(10_000);
  });

  it('audits every sensitive permission it names', () => {
    for (const p of AUDITED_PERMISSIONS) expect(PERMISSIONS).toContain(p);
  });

  it('has no duplicate permission strings', () => {
    expect(new Set(PERMISSIONS).size).toBe(PERMISSIONS.length);
  });
});
