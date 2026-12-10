import type { ProductListItem } from './catalog.js';
import type { PaymentInput } from './sale-math.js';

/** Types shared by the till (renderer) and the sales services (main). */

export interface SaleLineInput {
  productId: string;
  /** Quantity in thousandths, positive. */
  qtyThousandths: number;
  /** The code that was scanned or typed, kept on the receipt line for audit. */
  barcodeUsed: string | null;
  /** Manual price (needs `pos.price_override`). Omit to use the catalogue price. */
  unitPriceCentimes?: number;
  discountBp?: number;
  discountCentimes?: number;
}

export interface FinalizeSaleInput {
  /** Generated once per attempt by the till: sending the same sale twice never records it twice. */
  clientRequestId: string;
  lines: SaleLineInput[];
  discountBp?: number;
  discountCentimes?: number;
  customerId?: string | null;
  payments: PaymentInput[];
  note?: string | null;
}

export type RefundMethod = 'cash' | 'card';

export interface ReturnLineInput {
  /** The line of the ORIGINAL sale. */
  saleLineId: string;
  qtyThousandths: number;
}

export interface ReturnSaleInput {
  clientRequestId: string;
  saleId: string;
  lines: ReturnLineInput[];
  reason: string;
  refundMethod: RefundMethod;
}

export interface VoidSaleInput {
  clientRequestId: string;
  saleId: string;
  reason: string;
}

export interface SaleLineView {
  id: string;
  lineNo: number;
  productId: string;
  batchId: string | null;
  productName: string;
  unit: string;
  barcodeUsed: string | null;
  qtyThousandths: number;
  unitPriceCentimes: number;
  grossCentimes: number;
  discountCentimes: number;
  taxBp: number;
  taxCentimes: number;
  lineTotalCentimes: number;
  priceOverridden: boolean;
  /** For an original sale: how much of this line has already been returned. */
  returnedQtyThousandths: number;
}

export interface SalePaymentView {
  id: string;
  method: string;
  amountCentimes: number;
  receivedCentimes: number;
  changeCentimes: number;
  reference: string | null;
}

export interface SaleListItem {
  id: string;
  receiptNo: number;
  docType: 'sale' | 'return' | 'void';
  originalSaleId: string | null;
  userName: string | null;
  customerName: string | null;
  totalCentimes: number;
  creditCentimes: number;
  itemCount: number;
  occurredAt: string;
}

export interface SaleDetail extends SaleListItem {
  shiftId: string | null;
  subtotalCentimes: number;
  lineDiscountCentimes: number;
  discountCentimes: number;
  taxCentimes: number;
  roundingCentimes: number;
  paidCentimes: number;
  changeCentimes: number;
  note: string | null;
  reason: string | null;
  customerId: string | null;
  lines: SaleLineView[];
  payments: SalePaymentView[];
  /** Receipt numbers of documents that reference this one. */
  voidedByReceiptNo: number | null;
  returnReceiptNos: number[];
}

export interface SaleFilter {
  /** Receipt number, exact. */
  receiptNo?: number;
  shiftId?: string;
  from?: string;
  to?: string;
  limit?: number;
}

export interface ShiftView {
  id: string;
  userId: string;
  userName: string;
  openedAt: string;
  openingCashCentimes: number;
  closedAt: string | null;
  countedCashCentimes: number | null;
  expectedCashCentimes: number | null;
  differenceCentimes: number | null;
  status: 'open' | 'closed';
  note: string | null;
}

export interface ShiftSummary {
  shift: ShiftView;
  saleCount: number;
  returnCount: number;
  salesTotalCentimes: number;
  returnsTotalCentimes: number;
  cashSalesCentimes: number;
  cardSalesCentimes: number;
  creditSalesCentimes: number;
  cashInCentimes: number;
  cashOutCentimes: number;
  refundsCentimes: number;
  /** What the drawer should hold right now. */
  expectedCashCentimes: number;
}

export interface CloseShiftInput {
  shiftId: string;
  countedCashCentimes: number;
  note?: string | null;
}

export interface CashMovementInput {
  direction: 'in' | 'out';
  amountCentimes: number;
  /** Required: what was the money for? */
  reason: string;
}

/** The result of looking up what the cashier scanned or typed. */
export type PosLookup =
  | {
      kind: 'product';
      product: ProductListItem;
      barcode: string | null;
      /** Quantity this scan adds, in thousandths. `null` when the cashier must enter it (a loose-weight product scanned by its plain barcode). */
      qtyThousandths: number | null;
      /** Set when a price label fixed the amount. */
      unitPriceCentimes: number | null;
      /** Nearest expiry among stock on hand, if any batch is expired or close. */
      expiry: { date: string; expired: boolean } | null;
    }
  | { kind: 'none' };

export interface HeldCartSummary {
  id: string;
  label: string;
  userName: string | null;
  itemCount: number;
  createdAt: string;
}

export interface HoldCartInput {
  label: string;
  /** Opaque snapshot of the till's cart (JSON string, ≤ 200 KB). */
  payload: string;
}

export interface CustomerSummary {
  id: string;
  name: string;
  phone: string | null;
  creditLimitCentimes: number;
  balanceCentimes: number;
}

export interface CustomerInput {
  name: string;
  phone?: string | null;
}
