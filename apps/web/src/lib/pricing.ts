/**
 * Prices on the marketing site. Nothing here holds a price. Every number comes from the one shared
 * catalog in `@kitstak/billing`, the same one portal sign-up, billing and the payment gateway read
 * (docs/billing/CONTRACTS.md section 4). To change a price, change `packages/billing/src/catalog.ts`.
 *
 * This file re-exports the catalog and the quote, and adds a few phrases the site builds from them.
 * Apps priced per user (CRM, Projects, Pulse, Ledger) and Crew have three tiers and a price for each
 * extra user or person. The WMS is priced per warehouse, with an order allowance.
 */
import {
  CATALOG,
  PLANNED_PRODUCTS,
  formatMoney,
  isPlannedProductId,
  percentLabel,
  periodCents,
  plannedPriceTermsLabel,
  priceTermsLabel,
  tierFit,
} from '@kitstak/billing/catalog';
import type {
  BillingInterval,
  PlannedProductId,
  PlannedProductPricing,
  PriceTier,
  ProductId,
  ProductPricing,
} from '@kitstak/billing/catalog';

export {
  BILLING_INTERVALS,
  BILLING_POLICY,
  CATALOG,
  MAX_PEOPLE,
  MAX_SEATS,
  MAX_WAREHOUSES,
  PRICING_IS_PLACEHOLDER,
  extraUnitLabel,
  formatMoney,
  isBundle,
  listMonthlyCents,
  normalizeSelection,
  percentLabel,
  priceTermsLabel,
  productListLabel,
  startingPriceLabel,
  tierFit,
  tierLabel,
  wmsIncludedOrders,
} from '@kitstak/billing/catalog';
export { PLANNED_PRODUCTS, PLANNED_PRODUCT_IDS, isPlannedProductId } from '@kitstak/billing/catalog';
export type {
  BillingInterval,
  PlanSelection,
  PlannedProductId,
  PlannedProductPricing,
  PriceTier,
  ProductId,
  ProductPricing,
  Stack,
} from '@kitstak/billing/catalog';
export { quote, quoteSummaryLines } from '@kitstak/billing/quote';
export type { Quote, QuoteLine } from '@kitstak/billing/quote';

/** "20%": off every app but the largest when a plan has two or more. */
export const BUNDLE_OFF = percentLabel(CATALOG.bundlePercentOff);
/**
 * The bundle rule in one sentence (2026-12-07): the app that costs the most keeps its full price and every
 * other app gets the discount, so adding a small app never takes money off a big one.
 */
export const BUNDLE_RULE = `With two or more apps you save ${BUNDLE_OFF} on every app but your largest.`;
/** "15%": off when paying yearly. */
export const YEARLY_OFF = percentLabel(CATALOG.yearlyPercentOff);
/** 14: days in the free trial. */
export const TRIAL_DAYS = CATALOG.trialDays;
/** 30: days in the free trial when the WMS is in it. */
export const WMS_TRIAL_DAYS = CATALOG.wmsTrialDays;
/** The trial length in words: "14 days free, 30 with the WMS". */
export const TRIAL_LENGTH = `${TRIAL_DAYS} days free, ${WMS_TRIAL_DAYS} with the WMS`;
/** The line that sits under every start button. */
export const TRIAL_LINE = `${TRIAL_LENGTH}. No card needed.`;

/** Any app with a page on the site: one you can buy, or one announced with a planned price. */
export type PricedProductId = ProductId | PlannedProductId;

/** The catalog entry for a product. */
export function priceOf(product: ProductId): ProductPricing;
export function priceOf(product: PlannedProductId): PlannedProductPricing;
export function priceOf(product: PricedProductId): ProductPricing | PlannedProductPricing;
export function priceOf(product: PricedProductId): ProductPricing | PlannedProductPricing {
  return isPlannedProductId(product) ? PLANNED_PRODUCTS[product] : CATALOG.products[product];
}

/** True when the product is charged per user, so the seat count changes its line. */
export function isPerSeat(product: ProductId): boolean {
  return priceOf(product).quantityFrom === 'seats';
}

/** True when the product has tiers (Starter, Team, Business) and a price per extra unit. */
export function isTiered(product: PricedProductId): boolean {
  return priceOf(product).model === 'tiered';
}

function money(cents: number): string {
  return formatMoney(cents, { trimZeroCents: true });
}

/** The smallest monthly list amount a product starts at: its first tier, or one warehouse. */
export function startingCents(product: PricedProductId): number {
  const pricing = priceOf(product);
  return pricing.model === 'tiered' ? (pricing.tiers[0]?.monthlyCents ?? 0) : pricing.unitMonthlyCents;
}

/** The starting monthly list price: "$49" (the Starter tier), "$1,329" (one warehouse). */
export function listPrice(product: PricedProductId): string {
  return money(startingCents(product));
}

/**
 * A monthly list amount as the cards show it for the chosen way to pay. Paying yearly it is the
 * yearly price spread over 12 months ("$41.65"). Every list amount is whole dollars, so the yearly
 * price always splits into whole cents.
 */
export function perMonthFor(listMonthlyCents: number, interval: BillingInterval): string {
  return money(interval === 'yearly' ? periodCents(listMonthlyCents, 'yearly', false) / 12 : listMonthlyCents);
}

/** What a monthly list amount costs for a whole year, paid yearly: "$499.80". */
export function perYearFor(listMonthlyCents: number): string {
  return money(periodCents(listMonthlyCents, 'yearly', false));
}

/** The starting price as a monthly figure for the chosen way to pay: "$49", or "$41.65" paying yearly. */
export function unitPerMonth(product: PricedProductId, interval: BillingInterval): string {
  return perMonthFor(startingCents(product), interval);
}

/** The starting price for a whole year, paid yearly: "$499.80". */
export function unitPerYear(product: PricedProductId): string {
  return perYearFor(startingCents(product));
}

/** "a month for up to 5 users", "per warehouse a month": the words after the starting figure. */
export function monthlyTerms(product: PricedProductId): string {
  const pricing = priceOf(product);
  const first = pricing.tiers[0];
  if (pricing.model === 'tiered' && first) return `a month for up to ${first.upTo} ${pricing.unitPlural}`;
  return `per ${pricing.unit} a month`;
}

/** "each month", "per warehouse each year": the billing terms the catalog uses. */
export function yearlyTerms(product: PricedProductId): string {
  return isPlannedProductId(product) ? plannedPriceTermsLabel(product, 'yearly') : priceTermsLabel(product, 'yearly');
}

/**
 * The price in a sentence: "from $49 a month", "$1,329 per warehouse a month". Lower case, so it
 * reads after "The CRM is".
 */
export function priceInWords(product: PricedProductId): string {
  return isTiered(product) ? `from ${listPrice(product)} a month` : `${listPrice(product)} per ${priceOf(product).unit} a month`;
}

/** "From $49 a month": the starting price on its own, for a tile or a card. */
export function startingPrice(product: PricedProductId): string {
  const words = priceInWords(product);
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** "$6 per extra user", "$3 per extra person". null for the WMS. */
export function extraPrice(product: PricedProductId): string | null {
  const pricing = priceOf(product);
  return pricing.model === 'tiered' ? `${money(pricing.unitMonthlyCents)} per extra ${pricing.unit}` : null;
}

/** One tier as a row: its name, "Up to 15 users" and the price for the chosen way to pay. */
export interface TierRow {
  readonly name: PriceTier['name'];
  readonly reach: string;
  readonly price: string;
}

/** The tiers of a product as rows, smallest first. Empty for the WMS. */
export function tierRows(product: PricedProductId, interval: BillingInterval = 'monthly'): readonly TierRow[] {
  const pricing = priceOf(product);
  return pricing.tiers.map((tier) => ({
    name: tier.name,
    reach: `Up to ${tier.upTo} ${pricing.unitPlural}`,
    price: perMonthFor(tier.monthlyCents, interval),
  }));
}

/**
 * Every tier in short sentences: "Starter: $49 a month for up to 5 users. Team: $100 for up to 15.
 * Business: $200 for up to 35. Then $6 per extra user." For a place too small for a table.
 */
export function tiersInWords(product: PricedProductId): string | null {
  const pricing = priceOf(product);
  if (pricing.model !== 'tiered' || pricing.tiers.length === 0) return null;
  const parts = pricing.tiers.map((tier, index) =>
    index === 0
      ? `${tier.name}: ${money(tier.monthlyCents)} a month for up to ${tier.upTo} ${pricing.unitPlural}.`
      : `${tier.name}: ${money(tier.monthlyCents)} for up to ${tier.upTo}.`,
  );
  return `${parts.join(' ')} Then ${extraPrice(product)}.`;
}

/**
 * The tier a count lands on, in words: "Team tier, up to 15 users", "Business tier plus 3 extra users".
 * The cheapest way to cover the count, as `tierFit` works it out. null for the WMS.
 */
export function tierNote(product: ProductId, quantity: number): string | null {
  const fit = tierFit(product, quantity);
  if (!fit) return null;
  const pricing = priceOf(product);
  if (fit.extraUnits === 0) return `${fit.tier.name} tier, up to ${fit.tier.upTo} ${pricing.unitPlural}`;
  return `${fit.tier.name} tier plus ${fit.extraUnits} extra ${fit.extraUnits === 1 ? pricing.unit : pricing.unitPlural}`;
}

function count(value: number): string {
  return value.toLocaleString('en-US');
}

/** "10,000 orders a month included with each warehouse." */
export const WMS_ORDERS_INCLUDED = `${count(CATALOG.wmsOrders.includedPerWarehouse)} orders a month included with each warehouse`;
/** "$500 per extra 10,000 orders." */
export const WMS_ORDERS_EXTRA = `${money(CATALOG.wmsOrders.blockCents)} per extra ${count(CATALOG.wmsOrders.blockOrders)} orders`;
/** The order allowance in two short sentences, for the pricing page and the WMS page. */
export const WMS_ORDERS_RULE = `${WMS_ORDERS_INCLUDED}, pooled across your warehouses. ${WMS_ORDERS_EXTRA}, on your next bill.`;

/** Users above which the pricing screens offer "Talk to us". Self serve still works. */
export const TALK_TO_US_SEATS = CATALOG.talkToUsAbove.seats;
/** People on the floor above which the pricing screens offer "Talk to us". */
export const TALK_TO_US_PEOPLE = CATALOG.talkToUsAbove.people;
/** The line before the "Talk to us" link when a quote is above those sizes. */
export const TALK_TO_US_NOTE = 'A team this size can get help to move in and set up.';
/** The link text for a big team. */
export const TALK_TO_US_ACTION = 'Talk to us';
/** The line after the link: nobody has to talk to us to buy. */
export const TALK_TO_US_SELF_SERVE = 'You can still start on your own.';

/** The small print beside every planned price, so nobody reads it as something they can buy today. */
export const PLANNED_PRICE_NOTE = 'Planned price. You cannot buy it yet.';

/**
 * The worked example for a change in the middle of a period: one more CRM user past the tier, half
 * way through a month. You pay half the extra user price now and the full price each month after.
 */
export function midMonthSeatExample(): { readonly today: string; readonly eachMonth: string } {
  const extra = priceOf('crm').unitMonthlyCents;
  return {
    today: formatMoney(extra / 2),
    eachMonth: money(extra),
  };
}
