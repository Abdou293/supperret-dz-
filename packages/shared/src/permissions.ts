/**
 * Roles and the permission matrix.
 *
 * The matrix lives here (shared, testable, no database access) so the main
 * process, the renderer and the audit log all agree on who may do what.
 * The renderer only HIDES things; every privileged IPC handler checks the
 * permission again in the main process. Never trust the renderer.
 */

export const ROLES = ['owner', 'manager', 'cashier'] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  // Till
  'pos.sell',
  'pos.void_sale',
  'pos.return',
  'pos.discount_line',
  'pos.discount_total',
  'pos.price_override',
  'pos.hold_cart',
  'pos.credit_sale',
  'pos.open_drawer',
  'pos.reprint_receipt',
  'pos.sell_expired',

  // Shifts and cash
  'shift.open',
  'shift.close',
  'shift.cash_in',
  'shift.cash_out',
  'shift.view_others',

  // Catalogue
  'product.view',
  'product.create',
  'product.edit',
  'product.edit_price',
  'product.delete',
  'product.import',
  'product.print_labels',
  'product.view_cost',

  // Stock
  'stock.view',
  'stock.receive',
  'stock.adjust',
  'stock.waste',
  'stock.stocktake',
  'stock.transfer',

  // Partners
  'supplier.view',
  'supplier.manage',
  'supplier.pay',
  'customer.view',
  'customer.manage',
  'customer.collect_debt',
  'customer.set_credit_limit',

  // Reports
  'report.sales',
  'report.profit',
  'report.stock',
  'report.cash',
  'report.audit',
  'report.export',

  // System
  'settings.view',
  'settings.edit',
  'settings.printer',
  'user.view',
  'user.manage',
  'backup.create',
  'backup.restore',
  'license.manage',
  'sync.manage',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const CASHIER_PERMISSIONS: readonly Permission[] = [
  'pos.sell',
  'pos.hold_cart',
  'pos.reprint_receipt',
  'shift.open',
  'shift.close',
  'product.view',
  'customer.view',
  'stock.view',
];

const MANAGER_PERMISSIONS: readonly Permission[] = [
  ...CASHIER_PERMISSIONS,
  'pos.void_sale',
  'pos.return',
  'pos.discount_line',
  'pos.discount_total',
  'pos.credit_sale',
  'pos.open_drawer',
  'pos.sell_expired',
  'shift.cash_in',
  'shift.cash_out',
  'shift.view_others',
  'product.create',
  'product.edit',
  'product.edit_price',
  'product.import',
  'product.print_labels',
  'product.view_cost',
  'stock.receive',
  'stock.adjust',
  'stock.waste',
  'stock.stocktake',
  'stock.transfer',
  'supplier.view',
  'supplier.manage',
  'supplier.pay',
  'customer.manage',
  'customer.collect_debt',
  'report.sales',
  'report.stock',
  'report.cash',
  'report.export',
  'settings.view',
  'settings.printer',
  'backup.create',
];

/** Role -> permissions. Owner always holds every permission. */
export const ROLE_PERMISSIONS: Readonly<Record<Role, readonly Permission[]>> = Object.freeze({
  owner: PERMISSIONS,
  manager: MANAGER_PERMISSIONS,
  cashier: CASHIER_PERMISSIONS,
});

/** Discount and refund limits that come with a role (a user row may tighten them). */
export interface RoleLimits {
  /** Largest line/total discount as basis points of the amount (0 = none allowed). */
  maxDiscountBp: number;
  /** Largest discount in centimes per sale (0 = no extra cap). */
  maxDiscountCentimes: number;
  /** Largest refund in centimes without an owner PIN (0 = no extra cap). */
  maxRefundCentimes: number;
}

export const DEFAULT_ROLE_LIMITS: Readonly<Record<Role, RoleLimits>> = Object.freeze({
  owner: { maxDiscountBp: 10_000, maxDiscountCentimes: 0, maxRefundCentimes: 0 },
  manager: { maxDiscountBp: 2_000, maxDiscountCentimes: 500_000, maxRefundCentimes: 1_000_000 },
  cashier: { maxDiscountBp: 0, maxDiscountCentimes: 0, maxRefundCentimes: 0 },
});

const ROLE_SET: ReadonlySet<string> = new Set(ROLES);
const PERMISSION_SETS: Readonly<Record<Role, ReadonlySet<Permission>>> = Object.freeze({
  owner: new Set(ROLE_PERMISSIONS.owner),
  manager: new Set(ROLE_PERMISSIONS.manager),
  cashier: new Set(ROLE_PERMISSIONS.cashier),
});

/** True when `value` is one of the three roles. */
export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && ROLE_SET.has(value);
}

/** Every permission a role holds. */
export function permissionsForRole(role: Role): readonly Permission[] {
  return ROLE_PERMISSIONS[role];
}

/**
 * Permission check.
 * @param role the acting user's role
 * @param permission the permission required
 * @param extraGrants per-user extra permissions from the `users` table
 * @param revoked per-user removals from the `users` table (applied last)
 */
export function hasPermission(
  role: Role,
  permission: Permission,
  extraGrants: readonly Permission[] = [],
  revoked: readonly Permission[] = [],
): boolean {
  if (revoked.includes(permission)) return false;
  if (PERMISSION_SETS[role].has(permission)) return true;
  return extraGrants.includes(permission);
}

/** Actions that must always land in the audit log, whoever performs them. */
export const AUDITED_PERMISSIONS: readonly Permission[] = [
  'pos.void_sale',
  'pos.return',
  'pos.discount_line',
  'pos.discount_total',
  'pos.price_override',
  'pos.open_drawer',
  'pos.sell_expired',
  'product.edit_price',
  'product.delete',
  'stock.adjust',
  'stock.waste',
  'stock.stocktake',
  'customer.set_credit_limit',
  'settings.edit',
  'user.manage',
  'backup.restore',
  'license.manage',
];

export class PermissionDeniedError extends Error {
  readonly permission: Permission;
  readonly role: Role;
  constructor(role: Role, permission: Permission) {
    super(`Role "${role}" is not allowed to "${permission}"`);
    this.name = 'PermissionDeniedError';
    this.role = role;
    this.permission = permission;
  }
}
