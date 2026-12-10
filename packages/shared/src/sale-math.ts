/**
 * The arithmetic of a sale — pure, integer-only, shared by the till (to show the
 * cashier what is happening) and by the main process (which RECOMPUTES it and
 * never trusts the client's numbers).
 *
 * Conventions:
 *  - Prices are TAX-INCLUSIVE (what the customer sees on the shelf). The tax
 *    printed on the receipt is the part of the price that is tax.
 *  - A line discount is either a percentage (basis points) or a fixed amount.
 *  - A document discount is applied after line discounts and spread over the
 *    lines so that the parts add up to the whole, to the centime.
 */

import { AppError } from './errors.js';
import { BP_PER_100_PERCENT, allocateProportionally, lineAmount, mulDivRound, percentageOf, roundCash } from './money.js';

export interface CartLineInput {
  unitPriceCentimes: number;
  /** Always positive here; returns are computed with `proportionalAmount`. */
  qtyThousandths: number;
  taxBp: number;
  /** Percentage discount in basis points. Give this OR `discountCentimes`. */
  discountBp?: number;
  /** Fixed discount in centimes. */
  discountCentimes?: number;
}

export interface PricedLine {
  grossCentimes: number;
  /** The line's own discount. */
  discountCentimes: number;
  /** The line's share of the document discount. */
  docDiscountCentimes: number;
  /** What the customer pays for this line. */
  totalCentimes: number;
  /** The tax contained in `totalCentimes`. */
  taxCentimes: number;
}

export interface DocDiscountInput {
  bp?: number;
  centimes?: number;
}

export interface PricedCart {
  lines: PricedLine[];
  /** Sum of gross line amounts. */
  subtotalCentimes: number;
  /** Sum of line discounts. */
  lineDiscountCentimes: number;
  /** The document discount, in centimes. */
  docDiscountCentimes: number;
  /** Everything the customer owes before cash rounding. */
  totalCentimes: number;
  /** The tax contained in the total. */
  taxCentimes: number;
}

function bad(messageKey: string, message: string): never {
  throw new AppError('VALIDATION', message, { messageKey });
}

/** Tax contained in a tax-inclusive amount: `total - total / (1 + rate)`. */
export function extractInclusiveTax(totalCentimes: number, taxBp: number): number {
  if (taxBp === 0 || totalCentimes === 0) return 0;
  return totalCentimes - mulDivRound(totalCentimes, BP_PER_100_PERCENT, BP_PER_100_PERCENT + taxBp);
}

/** `amount × part / whole`, for returning part of a line. Rounds half away from zero. */
export function proportionalAmount(amountCentimes: number, part: number, whole: number): number {
  if (whole <= 0) throw new RangeError('whole must be positive');
  if (part === whole) return amountCentimes;
  return mulDivRound(amountCentimes, part, whole);
}

function lineDiscount(gross: number, line: CartLineInput): number {
  const hasBp = line.discountBp !== undefined && line.discountBp !== 0;
  const hasAmount = line.discountCentimes !== undefined && line.discountCentimes !== 0;
  if (hasBp && hasAmount) bad('pos.error.discount_both', 'give a percentage OR an amount, not both');
  if (hasBp) {
    const bp = line.discountBp as number;
    if (!Number.isInteger(bp) || bp < 0 || bp > BP_PER_100_PERCENT) bad('pos.error.discount_invalid', 'discount percentage out of range');
    return percentageOf(gross, bp);
  }
  if (hasAmount) {
    const amount = line.discountCentimes as number;
    if (!Number.isInteger(amount) || amount < 0) bad('pos.error.discount_invalid', 'discount must be a positive whole number of centimes');
    if (amount > gross) bad('pos.error.discount_too_big', 'a discount cannot exceed the line amount');
    return amount;
  }
  return 0;
}

/**
 * Prices a whole cart. Deterministic and integer-exact: the same lines always
 * give the same centimes, on the till, in the main process and in the cloud.
 */
export function priceCart(lines: readonly CartLineInput[], docDiscount: DocDiscountInput = {}): PricedCart {
  const gross: number[] = [];
  const own: number[] = [];
  const net: number[] = [];
  for (const line of lines) {
    if (!Number.isInteger(line.qtyThousandths) || line.qtyThousandths <= 0) bad('pos.error.bad_qty', 'quantity must be positive');
    if (!Number.isInteger(line.taxBp) || line.taxBp < 0) bad('pos.error.bad_tax', 'invalid tax rate');
    const g = lineAmount(line.unitPriceCentimes, line.qtyThousandths);
    const d = lineDiscount(g, line);
    gross.push(g);
    own.push(d);
    net.push(g - d);
  }

  const base = net.reduce((a, b) => a + b, 0);
  let doc = 0;
  const hasBp = docDiscount.bp !== undefined && docDiscount.bp !== 0;
  const hasAmount = docDiscount.centimes !== undefined && docDiscount.centimes !== 0;
  if (hasBp && hasAmount) bad('pos.error.discount_both', 'give a percentage OR an amount, not both');
  if (hasBp) {
    const bp = docDiscount.bp as number;
    if (!Number.isInteger(bp) || bp < 0 || bp > BP_PER_100_PERCENT) bad('pos.error.discount_invalid', 'discount percentage out of range');
    doc = percentageOf(base, bp);
  } else if (hasAmount) {
    const amount = docDiscount.centimes as number;
    if (!Number.isInteger(amount) || amount < 0) bad('pos.error.discount_invalid', 'discount must be a positive whole number of centimes');
    if (amount > base) bad('pos.error.discount_too_big', 'a discount cannot exceed the total');
    doc = amount;
  }

  const shares = allocateProportionally(doc, net);
  const priced: PricedLine[] = lines.map((line, i) => {
    const total = (net[i] as number) - (shares[i] as number);
    return {
      grossCentimes: gross[i] as number,
      discountCentimes: own[i] as number,
      docDiscountCentimes: shares[i] as number,
      totalCentimes: total,
      taxCentimes: extractInclusiveTax(total, line.taxBp),
    };
  });

  return {
    lines: priced,
    subtotalCentimes: gross.reduce((a, b) => a + b, 0),
    lineDiscountCentimes: own.reduce((a, b) => a + b, 0),
    docDiscountCentimes: doc,
    totalCentimes: priced.reduce((a, l) => a + l.totalCentimes, 0),
    taxCentimes: priced.reduce((a, l) => a + l.taxCentimes, 0),
  };
}

// ── Payments ────────────────────────────────────────────────────────────────

export type PaymentMethod = 'cash' | 'card' | 'credit';

export interface PaymentInput {
  method: PaymentMethod;
  /** The part of the amount due this payment settles. */
  amountCentimes: number;
  /** Cash only: what the customer handed over (≥ amount). Defaults to the amount. */
  receivedCentimes?: number;
  reference?: string | null;
}

export interface Settlement {
  /** The amount due after cash rounding. */
  dueCentimes: number;
  /** `due - total`: how much cash rounding added (+) or removed (−). */
  roundingCentimes: number;
  /** Cash and card actually settled. */
  paidCentimes: number;
  /** Put on the customer's account. */
  creditCentimes: number;
  /** Cash handed back. */
  changeCentimes: number;
}

/**
 * Checks that the payments settle the sale exactly and works out change and
 * credit. Cash rounding applies only when the sale is paid entirely in cash —
 * a card cannot be charged 12 centimes less.
 */
export function settlePayments(
  totalCentimes: number,
  payments: readonly PaymentInput[],
  cashRoundingCentimes: number,
): Settlement {
  if (payments.length === 0) bad('pos.error.no_payment', 'at least one payment is required');
  let cash = 0;
  let card = 0;
  let credit = 0;
  let received = 0;
  for (const p of payments) {
    if (!Number.isInteger(p.amountCentimes) || p.amountCentimes < 0) bad('pos.error.bad_payment', 'payment amounts must be positive whole centimes');
    if (p.method === 'cash') {
      const got = p.receivedCentimes ?? p.amountCentimes;
      if (!Number.isInteger(got) || got < p.amountCentimes) bad('pos.error.cash_short', 'cash received is less than the cash amount');
      cash += p.amountCentimes;
      received += got;
    } else if (p.method === 'card') {
      card += p.amountCentimes;
    } else {
      credit += p.amountCentimes;
    }
  }

  const cashOnly = card === 0 && credit === 0;
  const { rounded } = cashOnly ? roundCash(totalCentimes, cashRoundingCentimes) : { rounded: totalCentimes };
  if (cash + card + credit !== rounded) {
    bad('pos.error.payment_mismatch', `payments (${cash + card + credit}) do not equal the amount due (${rounded})`);
  }
  return {
    dueCentimes: rounded,
    roundingCentimes: rounded - totalCentimes,
    paidCentimes: cash + card,
    creditCentimes: credit,
    changeCentimes: received - cash,
  };
}
