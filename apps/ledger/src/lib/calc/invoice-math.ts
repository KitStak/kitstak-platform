/**
 * Invoice and credit note math (docs/ledger/SPEC.md 4.2, 4.5.4, 4.5.5). Pure, shared by the editor
 * (live totals) and the server (the stamped amounts). Stamp once, sum always:
 *   line amount = mulQuantityPrice(quantity, unit_price), unless the amount came from a source (WMS)
 *   line tax    = divRound(line amount x rate_millionths, 1000000), rounded per line
 *   totals      = plain sums of the stamped lines
 */
import { lineTax, mulQuantityPrice, toScaled, ZERO, type Cents } from '@/lib/money';

/** 4.2 bounds: quantities from minus 100,000,000 to under 100,000,000; prices 0 to under 1,000,000. */
const QTY_LIMIT = BigInt(100_000_000) * BigInt(1000);
const PRICE_LIMIT = BigInt(1_000_000) * BigInt(10_000);

export interface LineMathInput {
  readonly quantity: string;
  readonly unitPrice: string;
  /** Null when the line is not taxed. */
  readonly rateMillionths: number | null;
  /** The source's own amount (a WMS line). Wins over quantity times price. */
  readonly sourceAmountCents?: Cents | null;
}

export interface StampedLine {
  readonly amountCents: Cents;
  readonly taxCents: Cents;
}

const DECIMAL_RE = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;

/** The plain reason a quantity or price is out of bounds, or null when both are fine. */
export function lineProblem(quantity: string, unitPrice: string): string | null {
  if (!DECIMAL_RE.test(quantity.trim())) return 'The quantity is not a number.';
  if (!DECIMAL_RE.test(unitPrice.trim())) return 'The price is not a number.';
  const qty = toScaled(quantity, 3);
  const price = toScaled(unitPrice, 4);
  if (qty < -QTY_LIMIT || qty >= QTY_LIMIT) return 'The quantity is too large.';
  if (price < ZERO) return 'A price is zero or more. Use a negative quantity to take money off.';
  if (price >= PRICE_LIMIT) return 'The price is too large.';
  return null;
}

export function stampLine(line: LineMathInput): StampedLine {
  const amountCents = line.sourceAmountCents ?? mulQuantityPrice(line.quantity, line.unitPrice);
  const taxCents = line.rateMillionths === null ? ZERO : lineTax(amountCents, line.rateMillionths);
  return { amountCents, taxCents };
}

export interface DocumentTotals {
  readonly subtotalCents: Cents;
  readonly taxCents: Cents;
  readonly totalCents: Cents;
}

export function documentTotals(lines: readonly StampedLine[]): DocumentTotals {
  let subtotal = ZERO;
  let tax = ZERO;
  for (const line of lines) {
    subtotal += line.amountCents;
    tax += line.taxCents;
  }
  return { subtotalCents: subtotal, taxCents: tax, totalCents: subtotal + tax };
}

export interface TaxedLine extends StampedLine {
  readonly taxRateId: string | null;
  readonly taxRateName?: string | null;
  readonly rateMillionths: number | null;
}

export interface TaxByRate {
  readonly taxRateId: string;
  readonly name: string;
  readonly rateMillionths: number;
  /** The taxed lines' amounts. */
  readonly baseCents: Cents;
  /** The sum of the lines' tax, so the PDF adds up on paper (4.2). */
  readonly taxCents: Cents;
}

/** Tax per rate, as the sum of its lines, in the order rates first appear. */
export function taxByRate(lines: readonly TaxedLine[]): TaxByRate[] {
  const out = new Map<
    string,
    { taxRateId: string; name: string; rateMillionths: number; baseCents: Cents; taxCents: Cents }
  >();
  for (const line of lines) {
    if (!line.taxRateId || line.rateMillionths === null) continue;
    const found = out.get(line.taxRateId);
    if (found) {
      found.baseCents += line.amountCents;
      found.taxCents += line.taxCents;
    } else {
      out.set(line.taxRateId, {
        taxRateId: line.taxRateId,
        name: line.taxRateName ?? 'Sales tax',
        rateMillionths: line.rateMillionths,
        baseCents: line.amountCents,
        taxCents: line.taxCents,
      });
    }
  }
  return [...out.values()];
}

/** 82500 millionths reads `8.25%`; 71250 reads `7.125%`. Computed, never stored as a float. */
export function ratePercent(rateMillionths: number): string {
  const whole = Math.trunc(rateMillionths / 10_000);
  const rest = String(rateMillionths % 10_000)
    .padStart(4, '0')
    .replace(/0+$/, '');
  return `${whole}${rest ? `.${rest}` : ''}%`;
}

/** True when quantity times price is the line's amount, so the PDF may print them (4.5.4). */
export function quantityTimesPriceMatches(quantity: string, unitPrice: string, amountCents: Cents): boolean {
  return mulQuantityPrice(quantity, unitPrice) === amountCents;
}

/** `412`, `3,000`, `1.5`: the stored quantity without trailing zeros. */
export function quantityText(value: string): string {
  const [whole = '0', fraction = ''] = value.split('.');
  const trimmed = fraction.replace(/0+$/, '');
  const negative = whole.startsWith('-');
  const digits = (negative ? whole.slice(1) : whole).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '-' : ''}${digits}${trimmed ? `.${trimmed}` : ''}`;
}

/** `$18.5000` keeps four places only when the price needs them. */
export function priceText(value: string): string {
  const [whole = '0', fraction = ''] = value.split('.');
  const four = fraction.padEnd(4, '0').slice(0, 4);
  const places = four.slice(2) === '00' ? four.slice(0, 2) : four;
  return `$${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${places}`;
}
