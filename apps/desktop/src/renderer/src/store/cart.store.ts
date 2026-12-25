import { create } from 'zustand';
import { priceCart, uuidv7, type CustomerSummary, type FinalizeSaleInput, type PosLookup, type ProductListItem, type UnitCode } from '@grocerypos/shared';

/**
 * The till's cart. Held in the renderer because it changes with every beep;
 * nothing here is authoritative — `sales:finalize` re-prices everything in the
 * main process from the database.
 */

export interface CartLine {
  key: string;
  productId: string;
  nameAr: string;
  nameFr: string | null;
  unit: UnitCode;
  qtyThousandths: number;
  unitPriceCentimes: number;
  catalogPriceCentimes: number;
  taxBp: number;
  barcodeUsed: string | null;
  discountBp: number;
  discountCentimes: number;
  /** The price came from a scale label, not a manual override. */
  fromLabel: boolean;
  expired: boolean;
}

export interface DocDiscount {
  bp: number;
  centimes: number;
}

export interface CartState {
  lines: CartLine[];
  discount: DocDiscount;
  customer: CustomerSummary | null;
  /** The line touched last: highlighted, and what the +, − and Delete keys act on. */
  lastKey: string | null;
  /** Fresh for every sale attempt; reused on retry so a double click never sells twice. */
  requestId: string;
  addProduct: (p: ProductListItem, opts: { qty: number; barcode: string | null; unitPrice: number | null; expired: boolean }) => void;
  addFromLookup: (r: PosLookup, times?: number) => 'added' | 'needs_qty' | 'none';
  setQty: (key: string, qty: number) => void;
  setPrice: (key: string, price: number) => void;
  setLineDiscount: (key: string, d: { bp: number; centimes: number }) => void;
  remove: (key: string) => void;
  setDiscount: (d: DocDiscount) => void;
  setCustomer: (c: CustomerSummary | null) => void;
  clear: () => void;
  restore: (snapshot: string) => void;
  snapshot: () => string;
}

let seq = 0;
const newKey = (): string => `l${Date.now().toString(36)}${(seq += 1)}`;

export const useCart = create<CartState>((set, get) => ({
  lines: [],
  discount: { bp: 0, centimes: 0 },
  customer: null,
  lastKey: null,
  requestId: uuidv7(),

  addProduct: (p, opts) =>
    set((s) => {
      const fractional = p.unit === 'kg' || p.unit === 'g' || p.unit === 'liter' || p.unit === 'ml';
      const price = opts.unitPrice ?? p.priceCentimes;
      const same = s.lines.find(
        (l) => l.productId === p.id && l.unitPriceCentimes === price && l.discountBp === 0 && l.discountCentimes === 0 && l.expired === opts.expired && !fractional,
      );
      if (same !== undefined) {
        return { lines: s.lines.map((l) => (l === same ? { ...l, qtyThousandths: l.qtyThousandths + opts.qty } : l)), lastKey: same.key, requestId: uuidv7() };
      }
      const line: CartLine = {
        key: newKey(),
        productId: p.id,
        nameAr: p.nameAr,
        nameFr: p.nameFr,
        unit: p.unit,
        qtyThousandths: opts.qty,
        unitPriceCentimes: price,
        catalogPriceCentimes: p.priceCentimes,
        taxBp: p.taxBp,
        barcodeUsed: opts.barcode,
        discountBp: 0,
        discountCentimes: 0,
        fromLabel: opts.unitPrice !== null,
        expired: opts.expired,
      };
      return { lines: [...s.lines, line], lastKey: line.key, requestId: uuidv7() };
    }),

  addFromLookup: (r, times = 1) => {
    if (r.kind === 'none') return 'none';
    if (r.qtyThousandths === null) return 'needs_qty';
    get().addProduct(r.product, { qty: r.unitPriceCentimes === null ? r.qtyThousandths * times : r.qtyThousandths, barcode: r.barcode, unitPrice: r.unitPriceCentimes, expired: r.expiry?.expired ?? false });
    return 'added';
  },

  setQty: (key, qty) => set((s) => ({ lines: s.lines.map((l) => (l.key === key ? { ...l, qtyThousandths: qty } : l)), lastKey: key, requestId: uuidv7() })),
  setPrice: (key, price) => set((s) => ({ lines: s.lines.map((l) => (l.key === key ? { ...l, unitPriceCentimes: price, fromLabel: false } : l)), requestId: uuidv7() })),
  setLineDiscount: (key, d) => set((s) => ({ lines: s.lines.map((l) => (l.key === key ? { ...l, discountBp: d.bp, discountCentimes: d.centimes } : l)), requestId: uuidv7() })),
  remove: (key) => set((s) => ({ lines: s.lines.filter((l) => l.key !== key), lastKey: null, requestId: uuidv7() })),
  setDiscount: (discount) => set({ discount, requestId: uuidv7() }),
  setCustomer: (customer) => set({ customer }),
  clear: () => set({ lines: [], discount: { bp: 0, centimes: 0 }, customer: null, lastKey: null, requestId: uuidv7() }),

  snapshot: () => JSON.stringify({ lines: get().lines, discount: get().discount, customer: get().customer }),
  restore: (snapshot) => {
    try {
      const parsed = JSON.parse(snapshot) as Partial<Pick<CartState, 'lines' | 'discount' | 'customer'>>;
      set({ lines: parsed.lines ?? [], discount: parsed.discount ?? { bp: 0, centimes: 0 }, customer: parsed.customer ?? null, lastKey: null, requestId: uuidv7() });
    } catch {
      /* a corrupt snapshot leaves the cart as it was */
    }
  },
}));

/** Totals shown on screen. Throws never: bad input shows zeros. */
export function cartTotals(lines: readonly CartLine[], discount: DocDiscount): ReturnType<typeof priceCart> {
  try {
    return priceCart(
      lines.map((l) => ({
        unitPriceCentimes: l.unitPriceCentimes,
        qtyThousandths: l.qtyThousandths,
        taxBp: l.taxBp,
        ...(l.discountBp > 0 ? { discountBp: l.discountBp } : {}),
        ...(l.discountCentimes > 0 ? { discountCentimes: l.discountCentimes } : {}),
      })),
      { ...(discount.bp > 0 ? { bp: discount.bp } : {}), ...(discount.centimes > 0 ? { centimes: discount.centimes } : {}) },
    );
  } catch {
    return priceCart([]);
  }
}

/** What `sales:finalize` receives, minus payments. */
export function toSaleInput(lines: readonly CartLine[], discount: DocDiscount, customer: CustomerSummary | null, requestId: string): Omit<FinalizeSaleInput, 'payments'> {
  return {
    clientRequestId: requestId,
    customerId: customer?.id ?? null,
    ...(discount.bp > 0 ? { discountBp: discount.bp } : {}),
    ...(discount.centimes > 0 ? { discountCentimes: discount.centimes } : {}),
    lines: lines.map((l) => ({
      productId: l.productId,
      qtyThousandths: l.qtyThousandths,
      barcodeUsed: l.barcodeUsed,
      ...(l.unitPriceCentimes !== l.catalogPriceCentimes ? { unitPriceCentimes: l.unitPriceCentimes } : {}),
      ...(l.discountBp > 0 ? { discountBp: l.discountBp } : {}),
      ...(l.discountCentimes > 0 ? { discountCentimes: l.discountCentimes } : {}),
    })),
  };
}

/** Non-hook access for event handlers (the name must not start with `use`). */
export const cartNow = (): CartState => useCart.getState();
