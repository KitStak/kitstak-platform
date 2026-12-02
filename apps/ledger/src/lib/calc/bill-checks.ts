/**
 * The two checks an approver sees on a bill (docs/ledger/SPEC.md 4.7.2, 4.7.3), as pure functions.
 * Both warn; neither blocks.
 *
 *   receiptCheck   a bill line that points at a WMS purchase order line is flagged when it bills more
 *                  than was received, or its unit price is more than `price_tolerance_bp` above the
 *                  purchase order's unit cost (200 bp is 2%).
 *   agencyCheck    a temp agency bill's billed hours against the hours Crew approved for that agency
 *                  and week: `diffCents = divRound(diffHours x 100 x rate_cents, 100)`, flagged when
 *                  `abs(diffHours)` is more than the tolerance (0.50 by default). 412.00 billed against
 *                  396.00 at $19.75 is 16.00 hours and 31600 cents more.
 */
import { divRound, mulHoursRate, pow10, toScaled, type Cents } from '@/lib/money';

const ZERO = BigInt(0);

export interface ReceiptLineInput {
  readonly lineId: string;
  readonly poCode: string | null;
  /** Decimal text of what the bill line bills, or null when it has no quantity. */
  readonly billedQty: string | null;
  /** Decimal text of the bill line's unit price, or null. */
  readonly billedUnitPrice: string | null;
  /** What the warehouse received on that purchase order line, or null when the line was not found. */
  readonly receivedQty: number | null;
  /** The purchase order's unit cost in whole cents, or null when it has none. */
  readonly poUnitCostCents: Cents | null;
}

export type ReceiptFlag = 'over_received' | 'price_above_po' | 'po_line_missing';

export interface ReceiptLineCheck {
  readonly lineId: string;
  readonly poCode: string | null;
  readonly billedQty: string | null;
  readonly receivedQty: number | null;
  /** Billed quantity minus received quantity, decimal text, when both are known. */
  readonly overQty: string | null;
  readonly billedUnitPrice: string | null;
  readonly poUnitCostCents: string | null;
  readonly flags: readonly ReceiptFlag[];
}

export interface ReceiptCheck {
  readonly lines: readonly ReceiptLineCheck[];
  readonly flagged: boolean;
}

const QTY = 3;

function decimalText(scaled: bigint, scale: number): string {
  const negative = scaled < ZERO;
  const abs = negative ? -scaled : scaled;
  const unit = pow10(scale);
  const whole = (abs / unit).toString();
  const fraction = (abs % unit).toString().padStart(scale, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

/** Checks each bill line that points at a purchase order line. */
export function receiptCheck(lines: readonly ReceiptLineInput[], toleranceBp: number): ReceiptCheck {
  const out = lines.map((line): ReceiptLineCheck => {
    const flags: ReceiptFlag[] = [];
    let overQty: string | null = null;
    if (line.receivedQty === null) flags.push('po_line_missing');
    if (line.billedQty && line.receivedQty !== null) {
      const billed = toScaled(line.billedQty, QTY);
      const received = toScaled(String(line.receivedQty), QTY);
      overQty = decimalText(billed - received, QTY);
      if (billed > received) flags.push('over_received');
    }
    if (line.billedUnitPrice && line.poUnitCostCents !== null && line.poUnitCostCents > ZERO) {
      // Prices in hundredths of a cent (4 decimals of a dollar), compared without floats.
      const billed = toScaled(line.billedUnitPrice, 4);
      const po = line.poUnitCostCents * BigInt(100);
      const limit = divRound(po * BigInt(10_000 + Math.max(0, Math.trunc(toleranceBp))), BigInt(10_000));
      if (billed > limit) flags.push('price_above_po');
    }
    return {
      lineId: line.lineId,
      poCode: line.poCode,
      billedQty: line.billedQty,
      receivedQty: line.receivedQty,
      overQty,
      billedUnitPrice: line.billedUnitPrice,
      poUnitCostCents: line.poUnitCostCents === null ? null : line.poUnitCostCents.toString(),
      flags,
    };
  });
  return { lines: out, flagged: out.some((line) => line.flags.length > 0) };
}

/** A plain sentence for one checked line. */
export function receiptLineWords(line: ReceiptLineCheck): string {
  const po = line.poCode ?? 'the purchase order';
  if (line.flags.includes('po_line_missing')) return `The warehouse has no line like this on ${po} anymore.`;
  const parts: string[] = [];
  if (line.flags.includes('over_received')) parts.push(`bills ${line.billedQty} but the warehouse received ${line.receivedQty} on ${po}, ${line.overQty} more than arrived`);
  if (line.flags.includes('price_above_po')) parts.push(`the price is above the ${po} cost`);
  if (parts.length === 0) return `Matches what the warehouse received on ${po}.`;
  const text = parts.join(', and ');
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

export interface AgencyCheck {
  readonly billedHours: string;
  readonly crewHours: string;
  readonly diffHours: string;
  /** Present when the bill has one hourly rate. */
  readonly diffCents: string | null;
  readonly flagged: boolean;
}

const HRS = 2;

/** Billed hours against Crew's approved hours (4.7.3). Hours are decimal text, the rate whole cents. */
export function agencyCheck(input: { readonly billedHours: string; readonly crewHours: string; readonly rateCents: Cents | null; readonly toleranceHours: string }): AgencyCheck {
  const billed = toScaled(input.billedHours, HRS);
  const crew = toScaled(input.crewHours, HRS);
  const diff = billed - crew;
  const tolerance = toScaled(input.toleranceHours, HRS);
  const abs = diff < ZERO ? -diff : diff;
  const diffText = decimalText(diff, HRS);
  return {
    billedHours: decimalText(billed, HRS),
    crewHours: decimalText(crew, HRS),
    diffHours: diffText,
    diffCents: input.rateCents === null ? null : mulHoursRate(diffText, input.rateCents).toString(),
    flagged: abs > tolerance,
  };
}
