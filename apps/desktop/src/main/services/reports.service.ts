import type {
  CashReport,
  CashShiftRow,
  DashboardData,
  DebtRow,
  DebtsReport,
  ProductsReport,
  ReportPeriod,
  SalesDayRow,
  SalesReport,
  StockReport,
} from '@grocerypos/shared';
import { AppError, businessDate } from '@grocerypos/shared';
import { requireStoreId, type AppContext } from './context.js';
import { getMeta, META_KEYS } from './meta.service.js';

/**
 * Reports are plain read-only queries over the ledgers.
 *
 * Sign convention (§3): a return or void is a NEW sales document with NEGATIVE
 * amounts, so every net figure is simply a SUM over all documents. Dates the user
 * picks are LOCAL calendar days; they are turned into UTC instants here, once.
 */

export interface ReportViewer {
  /** May see cost, margin and stock value. */
  canSeeProfit: boolean;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Local `YYYY-MM-DD` start of day -> UTC ISO instant. */
function startOf(day: string): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d, 0, 0, 0, 0).toISOString();
}
function endExclusive(day: string): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d + 1, 0, 0, 0, 0).toISOString();
}
function checkPeriod(p: ReportPeriod): { from: string; to: string } {
  if (!DAY_RE.test(p.from) || !DAY_RE.test(p.to) || p.from > p.to) {
    throw new AppError('VALIDATION', 'bad period', { messageKey: 'reports.error.bad_period' });
  }
  const days = (Date.parse(p.to) - Date.parse(p.from)) / 86_400_000;
  if (days > 3700) throw new AppError('VALIDATION', 'period too long', { messageKey: 'reports.error.bad_period' });
  return { from: startOf(p.from), to: endExclusive(p.to) };
}

const num = (v: unknown): number => (typeof v === 'number' ? v : 0);

export function salesReport(ctx: AppContext, period: ReportPeriod, viewer: ReportViewer): SalesReport {
  const storeId = requireStoreId(ctx);
  const { from, to } = checkPeriod(period);
  const raw = ctx.db
    .prepare(
      `SELECT date(occurred_at, 'localtime') AS day,
              SUM(CASE WHEN doc_type = 'sale' THEN 1 WHEN doc_type = 'void' THEN -1 ELSE 0 END) AS invoices,
              SUM(CASE WHEN doc_type = 'sale' THEN total_centimes ELSE 0 END) AS gross,
              SUM(CASE WHEN doc_type != 'sale' THEN total_centimes ELSE 0 END) AS returns,
              SUM(total_centimes) AS net,
              SUM(tax_centimes) AS tax,
              SUM(total_centimes - tax_centimes - cost_centimes) AS profit
         FROM sales
        WHERE store_id = ? AND deleted_at IS NULL AND occurred_at >= ? AND occurred_at < ?
        GROUP BY day ORDER BY day`,
    )
    .all(storeId, from, to) as Record<string, unknown>[];
  const days: SalesDayRow[] = raw.map((r) => ({
    day: String(r.day),
    invoices: num(r.invoices),
    grossCentimes: num(r.gross),
    returnsCentimes: num(r.returns),
    netCentimes: num(r.net),
    taxCentimes: num(r.tax),
    profitCentimes: viewer.canSeeProfit ? num(r.profit) : null,
  }));
  const sum = (f: (d: SalesDayRow) => number): number => days.reduce((a, d) => a + f(d), 0);
  const payments = ctx.db
    .prepare(
      `SELECT p.method AS method, SUM(p.amount_centimes) AS amount
         FROM sale_payments p JOIN sales s ON s.id = p.sale_id
        WHERE s.store_id = ? AND s.deleted_at IS NULL AND p.deleted_at IS NULL AND s.occurred_at >= ? AND s.occurred_at < ?
        GROUP BY p.method ORDER BY amount DESC`,
    )
    .all(storeId, from, to) as { method: string; amount: number }[];
  return {
    period,
    days,
    totals: {
      invoices: sum((d) => d.invoices),
      grossCentimes: sum((d) => d.grossCentimes),
      returnsCentimes: sum((d) => d.returnsCentimes),
      netCentimes: sum((d) => d.netCentimes),
      taxCentimes: sum((d) => d.taxCentimes),
      profitCentimes: viewer.canSeeProfit ? sum((d) => d.profitCentimes ?? 0) : null,
    },
    payments: payments.map((p) => ({ method: p.method, amountCentimes: p.amount })),
  };
}

export function productsReport(ctx: AppContext, period: ReportPeriod, viewer: ReportViewer, limit = 200): ProductsReport {
  const storeId = requireStoreId(ctx);
  const { from, to } = checkPeriod(period);
  const rows = ctx.db
    .prepare(
      `SELECT l.product_id AS id, MAX(l.product_name) AS name, COALESCE(MAX(p.unit), 'piece') AS unit,
              SUM(l.qty_thousandths) AS qty, SUM(l.line_total_centimes) AS revenue,
              SUM(l.line_total_centimes - l.tax_centimes - CAST(ROUND(l.qty_thousandths * l.unit_cost_centimes / 1000.0) AS INTEGER)) AS profit
         FROM sale_lines l
         JOIN sales s ON s.id = l.sale_id
         LEFT JOIN products p ON p.id = l.product_id
        WHERE s.store_id = ? AND s.deleted_at IS NULL AND l.deleted_at IS NULL AND s.occurred_at >= ? AND s.occurred_at < ?
        GROUP BY l.product_id
       HAVING SUM(l.qty_thousandths) != 0
        ORDER BY revenue DESC
        LIMIT ?`,
    )
    .all(storeId, from, to, Math.min(Math.max(limit, 1), 1000)) as Record<string, unknown>[];
  return {
    period,
    rows: rows.map((r) => ({
      productId: String(r.id),
      name: String(r.name),
      qtyThousandths: num(r.qty),
      unit: String(r.unit),
      revenueCentimes: num(r.revenue),
      profitCentimes: viewer.canSeeProfit ? num(r.profit) : null,
    })),
  };
}

export function stockReport(ctx: AppContext, viewer: ReportViewer): StockReport {
  const storeId = requireStoreId(ctx);
  const raw = ctx.db
    .prepare(
      `SELECT c.name_ar AS cat, COUNT(*) AS products, SUM(MAX(ps.qty_thousandths, 0)) AS qty,
              SUM(CAST(ROUND(MAX(ps.qty_thousandths, 0) * CASE WHEN p.avg_cost_centimes > 0 THEN p.avg_cost_centimes ELSE p.cost_centimes END / 1000.0) AS INTEGER)) AS cost,
              SUM(CAST(ROUND(MAX(ps.qty_thousandths, 0) * p.price_centimes / 1000.0) AS INTEGER)) AS retail
         FROM products p
         JOIN product_stock ps ON ps.product_id = p.id
         LEFT JOIN categories c ON c.id = p.category_id
        WHERE p.store_id = ? AND p.deleted_at IS NULL AND p.active = 1 AND p.track_stock = 1
        GROUP BY p.category_id ORDER BY cost DESC`,
    )
    .all(storeId) as Record<string, unknown>[];
  const rows = raw.map((r) => ({
    categoryName: r.cat === null ? null : String(r.cat),
    products: num(r.products),
    qtyThousandths: num(r.qty),
    costValueCentimes: viewer.canSeeProfit ? num(r.cost) : null,
    retailValueCentimes: num(r.retail),
  }));
  return {
    rows,
    totalCostValueCentimes: viewer.canSeeProfit ? rows.reduce((a, r) => a + (r.costValueCentimes ?? 0), 0) : null,
    totalRetailValueCentimes: rows.reduce((a, r) => a + r.retailValueCentimes, 0),
  };
}

export function cashReport(ctx: AppContext, period: ReportPeriod): CashReport {
  const storeId = requireStoreId(ctx);
  const { from, to } = checkPeriod(period);
  const raw = ctx.db
    .prepare(
      `SELECT s.id, COALESCE(u.name, '') AS user_name, s.opened_at, s.closed_at, s.opening_cash_centimes AS opening,
              s.expected_cash_centimes AS expected, s.counted_cash_centimes AS counted, s.difference_centimes AS diff
         FROM shifts s LEFT JOIN users u ON u.id = s.user_id
        WHERE s.store_id = ? AND s.deleted_at IS NULL AND s.opened_at >= ? AND s.opened_at < ?
        ORDER BY s.opened_at DESC`,
    )
    .all(storeId, from, to) as Record<string, unknown>[];
  const shifts: CashShiftRow[] = raw.map((r) => ({
    id: String(r.id),
    userName: String(r.user_name),
    openedAt: String(r.opened_at),
    closedAt: r.closed_at === null ? null : String(r.closed_at),
    openingCentimes: num(r.opening),
    expectedCentimes: r.expected === null ? null : num(r.expected),
    countedCentimes: r.counted === null ? null : num(r.counted),
    differenceCentimes: r.diff === null ? null : num(r.diff),
  }));
  return { period, shifts, totalDifferenceCentimes: shifts.reduce((a, s) => a + (s.differenceCentimes ?? 0), 0) };
}

export function debtsReport(ctx: AppContext): DebtsReport {
  const storeId = requireStoreId(ctx);
  const q = (table: 'customers' | 'suppliers'): DebtRow[] =>
    (
      ctx.db
        .prepare(`SELECT id, name, phone, balance_centimes AS bal FROM ${table} WHERE store_id = ? AND deleted_at IS NULL AND balance_centimes > 0 ORDER BY bal DESC`)
        .all(storeId) as { id: string; name: string; phone: string | null; bal: number }[]
    ).map((r) => ({ id: r.id, name: r.name, phone: r.phone, balanceCentimes: r.bal }));
  const customers = q('customers');
  const suppliers = q('suppliers');
  return {
    customers,
    suppliers,
    customersTotalCentimes: customers.reduce((a, r) => a + r.balanceCentimes, 0),
    suppliersTotalCentimes: suppliers.reduce((a, r) => a + r.balanceCentimes, 0),
  };
}

export function dashboard(ctx: AppContext, viewer: ReportViewer, now: Date = new Date()): DashboardData {
  const today = businessDate(now);
  const weekAgo = businessDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6));
  const week = salesReport(ctx, { from: weekAgo, to: today }, viewer);
  const t = week.days.find((d) => d.day === today);
  const byDay = new Map(week.days.map((d) => [d.day, d.netCentimes]));
  const last7Days: { day: string; netCentimes: number }[] = [];
  for (let i = 6; i >= 0; i -= 1) {
    const day = businessDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - i));
    last7Days.push({ day, netCentimes: byDay.get(day) ?? 0 });
  }
  const top = productsReport(ctx, { from: today, to: today }, viewer, 5).rows.map((r) => ({ name: r.name, revenueCentimes: r.revenueCentimes }));
  const debts = debtsReport(ctx);
  const shift = ctx.db
    .prepare(
      `SELECT COALESCE((SELECT SUM(CASE WHEN direction = 'in' THEN amount_centimes ELSE -amount_centimes END) FROM cash_movements m WHERE m.shift_id = s.id), 0) AS moved
         FROM shifts s WHERE s.device_id = ? AND s.status = 'open' LIMIT 1`,
    )
    .get(ctx.deviceId) as { moved: number } | undefined;
  return {
    today: { salesCentimes: t?.netCentimes ?? 0, invoices: t?.invoices ?? 0, profitCentimes: viewer.canSeeProfit ? (t?.profitCentimes ?? 0) : null },
    drawerCentimes: shift === undefined ? null : shift.moved,
    last7Days,
    topProducts: top,
    customersOweCentimes: debts.customersTotalCentimes,
    weOweCentimes: debts.suppliersTotalCentimes,
    stockCostValueCentimes: viewer.canSeeProfit ? stockReport(ctx, viewer).totalCostValueCentimes : null,
    lastBackupAt: getMeta(ctx.db, META_KEYS.lastBackupAt),
  };
}
