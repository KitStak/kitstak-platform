/**
 * The one quote function (docs/billing/CONTRACTS.md section 4.3). PURE. Each line is `lineCents`, the
 * same graduated steps the gateway charges, so the quote and the invoice cannot differ by a cent.
 */
import {
  CATALOG,
  type BillingInterval,
  formatMoney,
  bundleAnchor,
  isBundle,
  isBundledLine,
  lineCents,
  listMonthlyCents,
  normalizeSelection,
  percentLabel,
  type PlanSelection,
  type PriceKey,
  priceKey,
  type ProductId,
  quantityFor,
  seatLimitFor,
  type TierFit,
  tierFit,
} from './catalog';

export interface QuoteLine {
  readonly product: ProductId;
  readonly name: string;
  readonly quantity: number;
  /** 'user' | 'users' | 'warehouse' | ... matched to quantity. */
  readonly unitLabel: string;
  /** The public monthly list price for this line (tier plus extra units, or units x unit price). */
  readonly listMonthlyCents: number;
  /** The tier and extra units a tiered line is priced on. null for a per unit app (WMS). */
  readonly tier: TierFit | null;
  /** What the gateway charges for this line per period. */
  readonly amountCents: number;
  readonly priceKey: PriceKey;
  /** True when this line is charged at its bundle price (a bundle, and not the largest app). */
  readonly bundled: boolean;
  /**
   * 'CRM: 4 users on Starter (up to 5) = $49 per month',
   * 'CRM: 18 users on Team (up to 15) + 3 extra x $6 = $118 per month',
   * 'WMS: 2 warehouses x $1,329 = $2,658 per month'.
   */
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
  /** sum(line list monthly) x periodMonths. */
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
  /** True above CATALOG.talkToUsAbove (seats with a per user app, or people with Crew): show "Talk to us". */
  readonly talkToUs: boolean;
}

function money(cents: number): string {
  return formatMoney(cents, { trimZeroCents: true });
}

/** The one line of math under an app. See QuoteLine.math. */
export function mathLine(product: ProductId, quantity: number): string {
  const pricing = CATALOG.products[product];
  const units = quantity === 1 ? pricing.unit : pricing.unitPlural;
  const fit = tierFit(product, quantity);
  if (fit) {
    const base = `${pricing.shortName}: ${quantity} ${units} on ${fit.tier.name} (up to ${fit.tier.upTo})`;
    const extra = fit.extraUnits > 0 ? ` + ${fit.extraUnits} extra x ${money(pricing.unitMonthlyCents)}` : '';
    return `${base}${extra} = ${money(fit.monthlyCents)} per month`;
  }
  return `${pricing.shortName}: ${quantity} ${units} x ${money(pricing.unitMonthlyCents)} = ${money(listMonthlyCents(product, quantity))} per month`;
}

/** Pure. Identity: listPeriodCents - yearlySavingsCents - bundleSavingsCents === totalCents. */
export function quote(selection: PlanSelection): Quote {
  const normalized = normalizeSelection(selection);
  const bundle = isBundle(normalized.products);
  const periodMonths: 1 | 12 = normalized.interval === 'yearly' ? 12 : 1;

  let listMonthly = 0;
  let beforeBundleCents = 0;
  const lines: QuoteLine[] = normalized.products.map((product) => {
    const pricing = CATALOG.products[product];
    const quantity = quantityFor(product, normalized);
    const bundled = isBundledLine(product, normalized);
    const list = listMonthlyCents(product, quantity);
    listMonthly += list;
    beforeBundleCents += lineCents(product, quantity, normalized.interval, false);
    return {
      product,
      name: pricing.name,
      quantity,
      unitLabel: quantity === 1 ? pricing.unit : pricing.unitPlural,
      listMonthlyCents: list,
      tier: tierFit(product, quantity),
      amountCents: lineCents(product, quantity, normalized.interval, bundled),
      priceKey: priceKey(product, normalized.interval, bundled),
      bundled,
      math: mathLine(product, quantity),
    };
  });

  const listPeriodCents = listMonthly * periodMonths;
  const totalCents = lines.reduce((sum, line) => sum + line.amountCents, 0);
  const usesSeats = normalized.products.some((id) => CATALOG.products[id].quantityFrom === 'seats');
  const talkToUs =
    (usesSeats && normalized.seats > CATALOG.talkToUsAbove.seats) ||
    (normalized.products.includes('crew') && normalized.people > CATALOG.talkToUsAbove.people);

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
    talkToUs,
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
