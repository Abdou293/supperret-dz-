/** Reports, dashboard and backups: shapes shared by the main process and the renderer. */

/** Inclusive local dates, `YYYY-MM-DD`. */
export interface ReportPeriod {
  from: string;
  to: string;
}

export interface SalesDayRow {
  day: string;
  invoices: number;
  grossCentimes: number;
  returnsCentimes: number;
  netCentimes: number;
  taxCentimes: number;
  /** null when the user may not see costs. */
  profitCentimes: number | null;
}
export interface PaymentTotal {
  method: string;
  amountCentimes: number;
}
export interface SalesReport {
  period: ReportPeriod;
  days: SalesDayRow[];
  totals: Omit<SalesDayRow, 'day'>;
  payments: PaymentTotal[];
}

export interface ProductReportRow {
  productId: string;
  name: string;
  qtyThousandths: number;
  unit: string;
  revenueCentimes: number;
  profitCentimes: number | null;
}
export interface ProductsReport {
  period: ReportPeriod;
  rows: ProductReportRow[];
}

export interface StockValueRow {
  categoryName: string | null;
  products: number;
  qtyThousandths: number;
  costValueCentimes: number | null;
  retailValueCentimes: number;
}
export interface StockReport {
  rows: StockValueRow[];
  totalCostValueCentimes: number | null;
  totalRetailValueCentimes: number;
}

export interface CashShiftRow {
  id: string;
  userName: string;
  openedAt: string;
  closedAt: string | null;
  openingCentimes: number;
  expectedCentimes: number | null;
  countedCentimes: number | null;
  differenceCentimes: number | null;
}
export interface CashReport {
  period: ReportPeriod;
  shifts: CashShiftRow[];
  totalDifferenceCentimes: number;
}

export interface DebtRow {
  id: string;
  name: string;
  phone: string | null;
  balanceCentimes: number;
}
export interface DebtsReport {
  customers: DebtRow[];
  suppliers: DebtRow[];
  customersTotalCentimes: number;
  suppliersTotalCentimes: number;
}

export interface DashboardData {
  today: { salesCentimes: number; invoices: number; profitCentimes: number | null };
  /** Cash expected in the drawer of the shift open on this device, if any. */
  drawerCentimes: number | null;
  last7Days: { day: string; netCentimes: number }[];
  topProducts: { name: string; revenueCentimes: number }[];
  customersOweCentimes: number;
  weOweCentimes: number;
  stockCostValueCentimes: number | null;
  lastBackupAt: string | null;
}

export interface BackupInfo {
  fileName: string;
  sizeBytes: number;
  createdAt: string;
  kind: 'manual' | 'auto' | 'before-restore' | 'before-update';
}

/** A translated table the renderer wants exported: the main process only lays it out. */
export interface ExportCell {
  /** Raw value for Excel (money in dinars, not centimes). */
  v: string | number | null;
  /** Display text for PDF. */
  d: string;
}
export interface ExportTable {
  title: string;
  subtitle: string;
  columns: { label: string; numeric: boolean }[];
  rows: ExportCell[][];
  footer: ExportCell[] | null;
  rtl: boolean;
}
export type ExportFormat = 'xlsx' | 'pdf' | 'csv';
