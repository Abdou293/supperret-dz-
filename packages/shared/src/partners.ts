/** Suppliers, purchases and customer accounts (P1-M5). */

export interface SupplierSummary {
  id: string;
  name: string;
  phone: string | null;
  addressLine: string | null;
  note: string | null;
  /** + means we owe the supplier. */
  balanceCentimes: number;
  active: boolean;
}

export interface SupplierInput {
  id?: string;
  name: string;
  phone?: string | null;
  addressLine?: string | null;
  note?: string | null;
  active?: boolean;
}

export interface LedgerEntryView {
  id: string;
  type: string;
  /** Signed: + increases the debt. */
  amountCentimes: number;
  note: string | null;
  userName: string | null;
  occurredAt: string;
  /** Running balance after this entry (oldest first). */
  balanceAfterCentimes: number;
}

export interface PartnerStatement<T> {
  partner: T;
  entries: LedgerEntryView[];
}

export interface SupplierPaymentInput {
  supplierId: string;
  amountCentimes: number;
  /** Paid in cash out of the open shift's drawer. */
  fromDrawer: boolean;
  note?: string | null;
}

export interface PurchaseLineInput {
  productId: string;
  qtyThousandths: number;
  /** Cost per base unit, in centimes. */
  unitCostCentimes: number;
  discountCentimes?: number;
  batchCode?: string | null;
  expiryDate?: string | null;
}

export interface PurchaseInput {
  supplierId: string | null;
  invoiceNo?: string | null;
  lines: PurchaseLineInput[];
  discountCentimes?: number;
  /** Paid now; the rest is added to what we owe the supplier. */
  paidCentimes: number;
  /** The payment came out of the cash drawer (needs an open shift). */
  paidFromDrawer: boolean;
  note?: string | null;
}

export interface PurchaseListItem {
  id: string;
  purchaseNo: number;
  supplierName: string | null;
  invoiceNo: string | null;
  totalCentimes: number;
  paidCentimes: number;
  itemCount: number;
  occurredAt: string;
}

export interface PurchaseLineView {
  productId: string;
  productName: string;
  qtyThousandths: number;
  unit: string;
  unitCostCentimes: number;
  discountCentimes: number;
  lineTotalCentimes: number;
  batchCode: string | null;
  expiryDate: string | null;
}

export interface PurchaseDetail extends PurchaseListItem {
  supplierId: string | null;
  subtotalCentimes: number;
  discountCentimes: number;
  note: string | null;
  userName: string | null;
  lines: PurchaseLineView[];
}

export interface CustomerDetail {
  id: string;
  name: string;
  phone: string | null;
  addressLine: string | null;
  note: string | null;
  creditLimitCentimes: number;
  balanceCentimes: number;
  active: boolean;
}

export interface CustomerEdit {
  id: string;
  name: string;
  phone?: string | null;
  addressLine?: string | null;
  note?: string | null;
  active?: boolean;
}

export interface CollectDebtInput {
  customerId: string;
  amountCentimes: number;
  method: 'cash' | 'card';
  note?: string | null;
}
