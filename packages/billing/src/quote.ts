/**
 * The one quote function (docs/billing/CONTRACTS.md section 4.3). PURE. The total is plain
 * `sum(unit amount x quantity)` with the unit amounts the gateway charges, so the quote and the invoice
 * cannot differ by a cent.
 */
import {
  CATALOG,
  type BillingInterval,
  formatMoney,
  bundleAnchor,
  isBundle,
  isBundledLine,
  normalizeSelection,
  percentLabel,
  type PlanSelection,
  type PriceKey,
  priceKey,
  type ProductId,
  quantityFor,
  seatLimitFor,
  unitCents,
} from './catalog';

export interface QuoteLine {
  readonly product: ProductId;
  readonly name: string;
  readonly quantity: number;
  /** 'user' | 'users' | 'warehouse' | ... matched to quantity. */
  readonly unitLabel: string;
  /** The public monthly list price for one unit. */
  readonly listUnitMonthlyCents: number;
  /** What the gateway charges per unit per period. */
  readonly unitCents: number;
  /** unitCents x quantity. */
  readonly amountCents: number;
  readonly priceKey: PriceKey;
  /** True when this line is charged at its bundle price (a bundle, and not the largest app). */
  readonly bundled: boolean;
  /** 'CRM: 5 users x $49 = $245 per month'. Pulse alone: 'Pulse: $169 per month for your whole team, up to 5 seats'. With CRM or Projects the line ends at 'team'. */
  readonly math: string;
}

export interface Quote {
  /** Normalized. */
  readonly selection: PlanSelection;
  readonly interval: BillingInterval;
  readonly periodMonths: 1 | 12;
  readonly isBundle: boolean;
  /** The app that pays its full price in a bundle (the largest line). null without a bundle. */
  readonly bundleAnchor: ProductId | null;
  readonly lines: readonly QuoteLine[];
  /** sum(list monthly x quantity) x periodMonths. */
  readonly listPeriodCents: number;
  /** 0 on monthly. */
  readonly yearlySavingsCents: number;
  /** 0 without a bundle. */
  readonly bundleSavingsCents: number;
  /** Per period, before tax = sum(lines.amountCents). */
  readonly totalCents: number;
  /** totalCents / periodMonths, exact. */
  readonly monthlyEquivalentCents: number;
  readonly seatLimit: number | null;
  /** Set when seats are above what Pulse covers: 'The Pulse price covers up to 5 seats.' else null. */
  readonly pulseSeatNote: string | null;
}

/**
 * `seatsFromPlan`: the plan has an app priced per seat (CRM or Projects). The flat price then
 * covers every seat in the plan (`seatLimitFor`), so the line does not say "up to 5 seats".
 */
function mathLine(product: ProductId, quantity: number, unitLabel: string, seatsFromPlan: boolean): string {
  const pricing = CATALOG.products[product];
  const list = formatMoney(pricing.cents.monthly, { trimZeroCents: true });
  if (pricing.quantityFrom === 'flat') {
    const seats =
      pricing.includedSeats === null || seatsFromPlan ? '' : `, up to ${pricing.includedSeats} seats`;
    return `${pricing.shortName}: ${list} per month for your whole team${seats}`;
  }
  const amount = formatMoney(pricing.cents.monthly * quantity, { trimZeroCents: true });
  const floor =
    pricing.minQuantity > 1 && quantity === pricing.minQuantity
      ? ` (${pricing.minQuantity} ${pricing.unitPlural} minimum)`
      : '';
  return `${pricing.shortName}: ${quantity} ${unitLabel} x ${list} = ${amount} per month${floor}`;
}

/** Pure. Identity: listPeriodCents - yearlySavingsCents - bundleSavingsCents === totalCents. */
export function quote(selection: PlanSelection): Quote {
  const normalized = normalizeSelection(selection);
  const bundle = isBundle(normalized.products);
  const periodMonths: 1 | 12 = normalized.interval === 'yearly' ? 12 : 1;
  const seatsFromPlan = normalized.products.some((id) => CATALOG.products[id].quantityFrom === 'seats');

  let listMonthlyCents = 0;
  let beforeBundleCents = 0;
  const lines: QuoteLine[] = normalized.products.map((product) => {
    const pricing = CATALOG.products[product];
    const quantity = quantityFor(product, normalized);
    const unitLabel = quantity === 1 ? pricing.unit : pricing.unitPlural;
    const bundled = isBundledLine(product, normalized);
    const unit = unitCents(product, normalized.interval, bundled);
    listMonthlyCents += pricing.cents.monthly * quantity;
    beforeBundleCents += unitCents(product, normalized.interval, false) * quantity;
    return {
      product,
      name: pricing.name,
      quantity,
      unitLabel,
      listUnitMonthlyCents: pricing.cents.monthly,
      unitCents: unit,
      amountCents: unit * quantity,
      priceKey: priceKey(product, normalized.interval, bundled),
      bundled,
      math: mathLine(product, quantity, unitLabel, seatsFromPlan),
    };
  });

  const listPeriodCents = listMonthlyCents * periodMonths;
  const totalCents = lines.reduce((sum, line) => sum + line.amountCents, 0);
  const pulseIncluded = CATALOG.products.pulse.includedSeats;
  const pulseSeatNote =
    normalized.products.includes('pulse') && pulseIncluded !== null && normalized.seats > pulseIncluded
      ? `The Pulse price covers up to ${pulseIncluded} seats.`
      : null;

  return {
    selection: normalized,
    interval: normalized.interval,
    periodMonths,
    isBundle: bundle,
    bundleAnchor: bundleAnchor(normalized),
    lines,
    listPeriodCents,
    yearlySavingsCents: listPeriodCents - beforeBundleCents,
    bundleSavingsCents: beforeBundleCents - totalCents,
    totalCents,
    monthlyEquivalentCents: totalCents / periodMonths,
    seatLimit: seatLimitFor(normalized),
    pulseSeatNote,
  };
}

/** The summary lines under the math, in order: list, yearly discount, bundle discount, total. */
export function quoteSummaryLines(
  q: Quote,
): readonly { label: string; amountCents: number; kind: 'list' | 'discount' | 'total' }[] {
  const out: { label: string; amountCents: number; kind: 'list' | 'discount' | 'total' }[] = [
    {
      label: q.periodMonths === 12 ? 'List price for 12 months' : 'List price',
      amountCents: q.listPeriodCents,
      kind: 'list',
    },
  ];
  if (q.yearlySavingsCents > 0) {
    out.push({
      label: `Yearly discount (${percentLabel(CATALOG.yearlyPercentOff)})`,
      amountCents: -q.yearlySavingsCents,
      kind: 'discount',
    });
  }
  if (q.bundleSavingsCents > 0) {
    out.push({
      label: `Bundle discount (${percentLabel(CATALOG.bundlePercentOff)} off every app but ${q.bundleAnchor ? CATALOG.products[q.bundleAnchor].shortName : 'the largest'})`,
      amountCents: -q.bundleSavingsCents,
      kind: 'discount',
    });
  }
  out.push({
    label: q.periodMonths === 12 ? 'Total per year' : 'Total per month',
    amountCents: q.totalCents,
    kind: 'total',
  });
  return out;
}
