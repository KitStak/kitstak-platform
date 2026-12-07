/**
 * The one pricing catalog for KitStak (docs/billing/CONTRACTS.md section 4). PURE: no imports, safe in
 * the browser and on the marketing site. Every screen, the quote, the Stripe mapping and the test
 * gateway read prices from here and from nowhere else.
 */

export const PRODUCT_IDS = ['crm', 'wms', 'projects', 'pulse', 'crew', 'ledger'] as const;
export type ProductId = (typeof PRODUCT_IDS)[number];
/** Always in PRODUCT_IDS order, no repeats. */
export type Stack = readonly ProductId[];
export type BillingInterval = 'monthly' | 'yearly';
export const BILLING_INTERVALS: readonly BillingInterval[] = ['monthly', 'yearly'];
/** 'people': Crew, priced per person on the floor (temps included, no sign in needed). */
export type QuantitySource = 'seats' | 'warehouses' | 'people' | 'flat';
export type UnitNoun = 'user' | 'warehouse' | 'person' | 'organization';

/** The three tiers every app priced per user or per person offers (2026-12-07, DECISIONS.md section 7). */
export type TierName = 'Starter' | 'Team' | 'Business';

export interface PriceTier {
  readonly name: TierName;
  /** The most users (or people) the tier price covers. */
  readonly upTo: number;
  /** The list price for the whole tier, per month, in cents. */
  readonly monthlyCents: number;
}

/**
 * How a product is priced.
 * 'tiered': a set price for up to N units, plus `unitMonthlyCents` for each unit past a tier, and the
 *   customer always pays the cheapest way to cover their count (crm, projects, pulse, ledger, crew).
 * 'per_unit': `unitMonthlyCents` x units (wms, per warehouse).
 */
export type PricingModel = 'tiered' | 'per_unit';

export interface ProductPricing {
  readonly id: ProductId;
  /** 'KitStak CRM' */
  readonly name: string;
  /** 'CRM' */
  readonly shortName: string;
  /** One plain line, shown on tiles and pickers. */
  readonly tagline: string;
  readonly unit: UnitNoun;
  readonly unitPlural: string;
  readonly quantityFrom: QuantitySource;
  /** Largest quantity a person can pick: seats 500, wms 50, crew 1000. */
  readonly max: number;
  readonly model: PricingModel;
  /** Smallest first. Empty for a per unit product. */
  readonly tiers: readonly PriceTier[];
  /** List cents per month for one unit: past a tier for a tiered product, every unit for a per unit one. */
  readonly unitMonthlyCents: number;
}

/**
 * Prices. On 2026-11-23 the owner chose the per product model for self serve signup, and on 2026-12-07 the
 * owner reset every price to sit about 39% under the stack a buyer would assemble from other vendors
 * (docs/billing/DECISIONS.md sections 1 and 6). Customers never see the word "preliminary". Change a price
 * here and nowhere else, then run `pnpm -F @kitstak/billing stripe:setup check` to see what Stripe needs.
 */
export const PRICING_IS_PLACEHOLDER = false;

/**
 * The money rules people ask about before they buy, in plain words. One place, so the pricing page,
 * sign-up, the cancel page and billing home always say the same thing. The refund sentence states
 * what the product does today (a canceled plan runs to the end of the paid period and nothing is
 * paid back for the time left). The owner confirms or changes it here before go-live.
 */
export const BILLING_POLICY = {
  payments: 'Card payments run on Stripe. KitStak never sees your full card number.',
  refund:
    'When you cancel, your plan stays on until the end of the month or year you paid for. We do not refund the time left. Charged by mistake? Tell us and we will fix it.',
} as const;

export const CATALOG: {
  readonly version: '2026-12b';
  readonly currency: 'usd';
  readonly bundlePercentOff: 20;
  readonly yearlyPercentOff: 15;
  readonly bundleMinProducts: 2;
  /** The free trial for a plan without the WMS. */
  readonly trialDays: 14;
  /** The free trial for a plan with the WMS in it: a warehouse takes longer to set up. */
  readonly wmsTrialDays: 30;
  /** Must equal GRACE_DAYS in @kitstak/entitlements (a test asserts it). */
  readonly graceDays: 7;
  readonly trialReminderDays: readonly [7, 3, 1, 0];
  readonly pauseMonths: readonly [1, 2, 3];
  /**
   * Roles that use no seat: guests, people who only manage billing (review round 2), and warehouse
   * staff who only sign in to the WMS and Crew (2026-12-07). Neither of those two apps is priced per seat.
   */
  readonly freeRoles: readonly ['guest', 'billing', 'warehouse'];
  readonly trialsPerUser: 1;
  /** Above this many users, or people on the floor, the pricing screens add a "Talk to us" link. Self serve still works. */
  readonly talkToUsAbove: { readonly seats: 100; readonly people: 500 };
  /**
   * WMS order allowance (2026-12-07). Each warehouse includes 10,000 shipped orders a month, pooled
   * across the org's warehouses. Each started block of 10,000 more is $500, billed with the next
   * bill, never discounted. The owner gets an email at 80% of the allowance.
   */
  readonly wmsOrders: {
    readonly includedPerWarehouse: 10000;
    readonly blockOrders: 10000;
    readonly blockCents: 50000;
    readonly warnAtPercent: 80;
  };
  readonly products: Readonly<Record<ProductId, ProductPricing>>;
} = {
  version: '2026-12b',
  currency: 'usd',
  bundlePercentOff: 20,
  yearlyPercentOff: 15,
  bundleMinProducts: 2,
  trialDays: 14,
  wmsTrialDays: 30,
  graceDays: 7,
  trialReminderDays: [7, 3, 1, 0],
  pauseMonths: [1, 2, 3],
  freeRoles: ['guest', 'billing', 'warehouse'],
  trialsPerUser: 1,
  talkToUsAbove: { seats: 100, people: 500 },
  wmsOrders: { includedPerWarehouse: 10000, blockOrders: 10000, blockCents: 50000, warnAtPercent: 80 },
  products: {
    crm: {
      id: 'crm',
      name: 'KitStak CRM',
      shortName: 'CRM',
      tagline: 'Track every customer, deal and follow up in one place.',
      unit: 'user',
      unitPlural: 'users',
      quantityFrom: 'seats',
      max: 500,
      model: 'tiered',
      tiers: [
        { name: 'Starter', upTo: 5, monthlyCents: 4900 },
        { name: 'Team', upTo: 15, monthlyCents: 10000 },
        { name: 'Business', upTo: 35, monthlyCents: 20000 },
      ],
      unitMonthlyCents: 600,
    },
    wms: {
      id: 'wms',
      name: 'KitStak WMS',
      shortName: 'WMS',
      tagline: 'Run receiving, inventory, picking and shipping in your warehouse.',
      unit: 'warehouse',
      unitPlural: 'warehouses',
      quantityFrom: 'warehouses',
      max: 50,
      model: 'per_unit',
      tiers: [],
      unitMonthlyCents: 132900,
    },
    projects: {
      id: 'projects',
      name: 'KitStak Projects',
      shortName: 'Projects',
      tagline: 'Plan work, assign tasks and see what is due.',
      unit: 'user',
      unitPlural: 'users',
      quantityFrom: 'seats',
      max: 500,
      model: 'tiered',
      tiers: [
        { name: 'Starter', upTo: 5, monthlyCents: 4900 },
        { name: 'Team', upTo: 15, monthlyCents: 10000 },
        { name: 'Business', upTo: 35, monthlyCents: 20000 },
      ],
      unitMonthlyCents: 600,
    },
    pulse: {
      id: 'pulse',
      name: 'KitStak Pulse',
      shortName: 'Pulse',
      tagline: 'See the profit on every job, client and month.',
      unit: 'user',
      unitPlural: 'users',
      quantityFrom: 'seats',
      max: 500,
      model: 'tiered',
      tiers: [
        { name: 'Starter', upTo: 5, monthlyCents: 17900 },
        { name: 'Team', upTo: 15, monthlyCents: 25000 },
        { name: 'Business', upTo: 35, monthlyCents: 37500 },
      ],
      unitMonthlyCents: 900,
    },
    crew: {
      id: 'crew',
      name: 'KitStak Crew',
      shortName: 'Crew',
      tagline: 'Schedule the floor, clock people in and plan the labor tomorrow needs.',
      unit: 'person',
      unitPlural: 'people',
      quantityFrom: 'people',
      max: 1000,
      model: 'tiered',
      tiers: [
        { name: 'Starter', upTo: 10, monthlyCents: 3500 },
        { name: 'Team', upTo: 50, monthlyCents: 15000 },
        { name: 'Business', upTo: 150, monthlyCents: 30000 },
      ],
      unitMonthlyCents: 300,
    },
    ledger: {
      id: 'ledger',
      name: 'KitStak Ledger',
      shortName: 'Ledger',
      tagline: 'Send invoices, collect what you are owed, pay bills and close the month.',
      unit: 'user',
      unitPlural: 'users',
      quantityFrom: 'seats',
      max: 500,
      model: 'tiered',
      tiers: [
        { name: 'Starter', upTo: 5, monthlyCents: 17900 },
        { name: 'Team', upTo: 15, monthlyCents: 25000 },
        { name: 'Business', upTo: 35, monthlyCents: 37500 },
      ],
      unitMonthlyCents: 900,
    },
  },
};

/**
 * Apps that are announced with a price but cannot be bought yet. Empty since Crew and Ledger launched
 * (2026-12-02). A new app starts here with its price so kitstak.com can show it beside "Coming soon";
 * at launch its entry moves into PRODUCT_IDS and CATALOG.products (with its Stripe prices and module key).
 */
export const PLANNED_PRODUCT_IDS = [] as const;
export type PlannedProductId = (typeof PLANNED_PRODUCT_IDS)[number];

export interface PlannedProductPricing {
  readonly id: PlannedProductId;
  readonly name: string;
  readonly shortName: string;
  readonly tagline: string;
  readonly unit: UnitNoun;
  readonly unitPlural: string;
  readonly quantityFrom: QuantitySource;
  /** Same pricing fields as CATALOG.products, so the move into it is a copy. */
  readonly model: PricingModel;
  readonly tiers: readonly PriceTier[];
  readonly unitMonthlyCents: number;
}

export const PLANNED_PRODUCTS: Readonly<Record<PlannedProductId, PlannedProductPricing>> = {};

export function isPlannedProductId(value: string): value is PlannedProductId {
  return (PLANNED_PRODUCT_IDS as readonly string[]).includes(value);
}

/** 'per person each month', 'each year for your whole team'. The planned twin of priceTermsLabel. */
export function plannedPriceTermsLabel(product: PlannedProductId, interval: BillingInterval): string {
  const period = interval === 'yearly' ? 'year' : 'month';
  const pricing: PlannedProductPricing = PLANNED_PRODUCTS[product];
  if (pricing.quantityFrom === 'flat') return `each ${period} for your whole team`;
  if (pricing.model === 'tiered') return `each ${period}`;
  return `per ${pricing.unit} each ${period}`;
}

export const MAX_SEATS = 500;
export const MAX_WAREHOUSES = 50;
/** Crew: people on the floor, temps included. */
export const MAX_PEOPLE = 1000;

export interface PlanSelection {
  readonly products: Stack;
  /** 1..500, people who sign in; used by crm and projects. */
  readonly seats: number;
  /** 1..50, used by wms. */
  readonly warehouses: number;
  /** 1..1000, people on the floor; used by crew. */
  readonly people: number;
  readonly interval: BillingInterval;
}

export const DEFAULT_SELECTION: PlanSelection = Object.freeze({
  products: Object.freeze([]) as Stack,
  seats: 1,
  warehouses: 1,
  people: 1,
  interval: 'monthly',
});

export function isProductId(value: string): value is ProductId {
  return (PRODUCT_IDS as readonly string[]).includes(value);
}

/** Cleans a list of product ids: unknown ids dropped, repeats dropped, PRODUCT_IDS order. */
export function toStack(products: readonly string[]): Stack {
  const wanted = new Set(products);
  return PRODUCT_IDS.filter((id) => wanted.has(id));
}

/** 'crm,wms' to a stack. The legacy value 'both' means crm and wms. */
export function parseStack(value: string | null | undefined): Stack {
  if (!value) return [];
  const parts = value
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part.length > 0);
  if (parts.includes('both')) return toStack([...parts, 'crm', 'wms']);
  return toStack(parts);
}

export function stackParam(stack: Stack): string {
  return toStack(stack).join(',');
}

export function toggleProduct(stack: Stack, product: ProductId): Stack {
  return stack.includes(product)
    ? toStack(stack.filter((id) => id !== product))
    : toStack([...stack, product]);
}

/** True when the stack gets the bundle discount. */
export function isBundle(stack: Stack): boolean {
  return toStack(stack).length >= CATALOG.bundleMinProducts;
}

/** Days in the free trial for these apps: 30 with the WMS, 14 without. */
export function trialDaysFor(stack: Stack): number {
  return toStack(stack).includes('wms') ? CATALOG.wmsTrialDays : CATALOG.trialDays;
}

function clampWhole(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof parsed !== 'number' || !Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(Math.round(parsed), min), max);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Clamps and cleans untrusted input. Never throws. Unknown products are dropped. */
export function normalizeSelection(input: unknown): PlanSelection {
  if (!isRecord(input)) return DEFAULT_SELECTION;
  const rawProducts = input.products;
  const products = Array.isArray(rawProducts)
    ? toStack(rawProducts.filter((entry): entry is string => typeof entry === 'string'))
    : typeof rawProducts === 'string'
      ? parseStack(rawProducts)
      : [];
  const rawInterval = input.interval;
  const interval: BillingInterval = rawInterval === 'yearly' || rawInterval === 'annual' ? 'yearly' : 'monthly';
  return {
    products,
    seats: clampWhole(input.seats, 1, MAX_SEATS, 1),
    warehouses: clampWhole(input.warehouses, 1, MAX_WAREHOUSES, 1),
    people: clampWhole(input.people, 1, MAX_PEOPLE, 1),
    interval,
  };
}

/** Units a product is priced on: seats, warehouses, people, or 1 for a flat price. At least 1. */
export function quantityFor(product: ProductId, selection: PlanSelection): number {
  const source = CATALOG.products[product].quantityFrom;
  const raw =
    source === 'seats'
      ? selection.seats
      : source === 'warehouses'
        ? selection.warehouses
        : source === 'people'
          ? selection.people
          : 1;
  return Math.max(1, Math.round(raw));
}

/** How a tiered price covers a count: the tier it starts from and the units paid for past it. */
export interface TierFit {
  readonly tier: PriceTier;
  /** Units paid at `unitMonthlyCents` on top of the tier. 0 when the tier covers everyone. */
  readonly extraUnits: number;
  /** tier price + extra units x unit price, per month, list. */
  readonly monthlyCents: number;
}

/**
 * The cheapest way to cover `quantity` units of a tiered product: some tier plus units past it. A tie
 * goes to the bigger tier (more room, same money). null for a per unit product.
 */
export function tierFit(product: ProductId, quantity: number): TierFit | null {
  const pricing = CATALOG.products[product];
  if (pricing.model !== 'tiered') return null;
  const count = Math.max(1, Math.round(quantity));
  let best: TierFit | null = null;
  for (const tier of pricing.tiers) {
    const extraUnits = Math.max(0, count - tier.upTo);
    const monthlyCents = tier.monthlyCents + extraUnits * pricing.unitMonthlyCents;
    if (best === null || monthlyCents <= best.monthlyCents) best = { tier, extraUnits, monthlyCents };
  }
  return best;
}

/** The monthly list price for this many units, before any discount. */
export function listMonthlyCents(product: ProductId, quantity: number): number {
  const fit = tierFit(product, quantity);
  if (fit) return fit.monthlyCents;
  return CATALOG.products[product].unitMonthlyCents * Math.max(1, Math.round(quantity));
}

/**
 * One step of a graduated price, the shape Stripe bills tiered prices in. Units 1 to `upTo` that fall in
 * this step cost `unitCents` each, and the step adds `flatCents` once. `upTo` null: no upper end.
 */
export interface PriceStep {
  readonly upTo: number | null;
  readonly flatCents: number;
  readonly unitCents: number;
}

/**
 * The graduated steps for a product at list monthly prices. Summing them for any count gives exactly
 * `listMonthlyCents`, so Stripe (which bills these steps) and the quote can never differ. A per unit
 * product is one open step.
 */
export function listPriceSteps(product: ProductId): readonly PriceStep[] {
  const pricing = CATALOG.products[product];
  if (pricing.model !== 'tiered') return [{ upTo: null, flatCents: 0, unitCents: pricing.unitMonthlyCents }];
  const top = pricing.tiers.reduce((most, tier) => Math.max(most, tier.upTo), 0);
  const steps: { upTo: number; flatCents: number; unitCents: number }[] = [
    { upTo: 1, flatCents: listMonthlyCents(product, 1), unitCents: 0 },
  ];
  for (let count = 2; count <= top + 1; count++) {
    const step = listMonthlyCents(product, count) - listMonthlyCents(product, count - 1);
    const last = steps[steps.length - 1]!;
    if (last.unitCents === step) last.upTo = count;
    else steps.push({ upTo: count, flatCents: 0, unitCents: step });
  }
  return steps.map((step, index) => ({ ...step, upTo: index === steps.length - 1 ? null : step.upTo }));
}

/**
 * A list monthly amount moved to a billing period and bundle price: x12 less 15% for yearly, less 20%
 * for a bundled line. Every list amount is whole dollars, so this is always a whole number of cents.
 */
export function periodCents(listMonthly: number, interval: BillingInterval, bundle: boolean): number {
  const months = interval === 'yearly' ? 12 : 1;
  const yearly = interval === 'yearly' ? 100 - CATALOG.yearlyPercentOff : 100;
  const bundled = bundle ? 100 - CATALOG.bundlePercentOff : 100;
  return Math.round((listMonthly * months * yearly * bundled) / 10000);
}

/** The graduated steps the gateway charges for one price key: list steps moved to its period and bundle price. */
export function priceSteps(product: ProductId, interval: BillingInterval, bundle: boolean): readonly PriceStep[] {
  return listPriceSteps(product).map((step) => ({
    upTo: step.upTo,
    flatCents: periodCents(step.flatCents, interval, bundle),
    unitCents: periodCents(step.unitCents, interval, bundle),
  }));
}

/** What a graduated set of steps charges for a count. */
export function stepsAmount(steps: readonly PriceStep[], quantity: number): number {
  const count = Math.max(0, Math.round(quantity));
  let total = 0;
  let from = 0;
  for (const step of steps) {
    if (count <= from) break;
    const to = step.upTo === null ? count : Math.min(count, step.upTo);
    total += step.flatCents + (to - from) * step.unitCents;
    from = step.upTo ?? count;
  }
  return total;
}

/** What the gateway charges for one line for one period: this many units, this period, bundle price or not. */
export function lineCents(product: ProductId, quantity: number, interval: BillingInterval, bundle: boolean): number {
  return stepsAmount(priceSteps(product, interval, bundle), quantity);
}

/** Orders a month the WMS plan includes: 10,000 per warehouse, pooled. */
export function wmsIncludedOrders(warehouses: number): number {
  return CATALOG.wmsOrders.includedPerWarehouse * Math.max(1, Math.round(warehouses));
}

export interface WmsOverage {
  readonly includedOrders: number;
  readonly extraOrders: number;
  /** Started blocks of 10,000 extra orders. */
  readonly blocks: number;
  readonly cents: number;
}

/** What a month of shipped orders costs past the allowance. Every started block of 10,000 is $500. */
export function wmsOverage(orders: number, warehouses: number): WmsOverage {
  const includedOrders = wmsIncludedOrders(warehouses);
  const extraOrders = Math.max(0, Math.round(orders) - includedOrders);
  const blocks = Math.ceil(extraOrders / CATALOG.wmsOrders.blockOrders);
  return { includedOrders, extraOrders, blocks, cents: blocks * CATALOG.wmsOrders.blockCents };
}

/**
 * The app that pays its full price in a bundle: the one with the largest monthly list amount for this
 * plan (unit list price x units). Ties go to the first in PRODUCT_IDS order. Every other app gets the
 * bundle discount, so adding a small app never takes money off a big one (2026-12-07, DECISIONS.md
 * section 6). null when the plan is not a bundle. The billing period does not change the answer.
 */
export function bundleAnchor(selection: PlanSelection): ProductId | null {
  const stack = toStack(selection.products);
  if (!isBundle(stack)) return null;
  let anchor: ProductId | null = null;
  let largest = -1;
  for (const product of stack) {
    const amount = listMonthlyCents(product, quantityFor(product, selection));
    if (amount > largest) {
      anchor = product;
      largest = amount;
    }
  }
  return anchor;
}

/** True when this app's line is charged at its bundle price: the plan is a bundle and the app is not the anchor. */
export function isBundledLine(product: ProductId, selection: PlanSelection): boolean {
  const anchor = bundleAnchor(selection);
  return anchor !== null && anchor !== product && toStack(selection.products).includes(product);
}

/** Seats the plan allows: the seat count when an app priced per user is in it, else null (WMS or Crew only). */
export function seatLimitFor(selection: PlanSelection): number | null {
  const stack = toStack(selection.products);
  if (stack.some((id) => CATALOG.products[id].quantityFrom === 'seats')) return selection.seats;
  return null;
}

export type PriceKey =
  | `kitstak_${ProductId}_${BillingInterval}`
  | `kitstak_${ProductId}_${BillingInterval}_bundle`;

export function priceKey(product: ProductId, interval: BillingInterval, bundle: boolean): PriceKey {
  return bundle ? `kitstak_${product}_${interval}_bundle` : `kitstak_${product}_${interval}`;
}

const PRICE_KEY_RE = /^kitstak_([a-z]+)_(monthly|yearly)(_bundle)?$/;

export function parsePriceKey(
  key: string,
): { product: ProductId; interval: BillingInterval; bundle: boolean } | null {
  const match = PRICE_KEY_RE.exec(key);
  if (!match) return null;
  const product = match[1] ?? '';
  if (!isProductId(product)) return null;
  return { product, interval: match[2] as BillingInterval, bundle: match[3] !== undefined };
}

/** All 24 price lookup keys, in PRODUCT_IDS order. */
export function allPriceKeys(): readonly PriceKey[] {
  const keys: PriceKey[] = [];
  for (const product of PRODUCT_IDS) {
    for (const interval of BILLING_INTERVALS) {
      keys.push(priceKey(product, interval, false), priceKey(product, interval, true));
    }
  }
  return keys;
}

/** The graduated steps a price key charges, read from the catalog. */
export function priceKeySteps(key: PriceKey): readonly PriceStep[] {
  const parsed = parsePriceKey(key);
  if (!parsed) throw new Error(`Unknown price key: ${key}`);
  return priceSteps(parsed.product, parsed.interval, parsed.bundle);
}

function groupThousands(whole: number): string {
  return String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** '$1,479.00'. With trimZeroCents: '$29' but still '$23.20'. Never rounds. Negative: '-$98.80'. */
export function formatMoney(cents: number, options?: { trimZeroCents?: boolean }): string {
  const safe = Number.isFinite(cents) ? Math.trunc(cents) : 0;
  const negative = safe < 0;
  const absolute = Math.abs(safe);
  const whole = Math.floor(absolute / 100);
  const fraction = absolute % 100;
  const body =
    options?.trimZeroCents && fraction === 0
      ? groupThousands(whole)
      : `${groupThousands(whole)}.${String(fraction).padStart(2, '0')}`;
  return `${negative ? '-' : ''}$${body}`;
}

/** 20 to '20%'. */
export function percentLabel(percent: number): string {
  return `${percent}%`;
}

function safeTimeZone(timeZone: string | undefined): string {
  if (!timeZone) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return timeZone;
  } catch {
    return 'UTC';
  }
}

/** 'Dec 7, 2026' in the given IANA zone (default 'UTC'). One date format for every billing screen. */
export function formatDay(date: Date, timeZone?: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: safeTimeZone(timeZone),
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(date);
}

/** 'Dec 7' in the given IANA zone. The short form banners use (SPEC 9.2). */
export function formatDayShort(date: Date, timeZone?: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: safeTimeZone(timeZone),
    month: 'short',
    day: 'numeric',
  }).format(date);
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whole days until a date, rounded up, never below 0. */
export function daysLeft(until: Date, now: Date): number {
  const ms = until.getTime() - now.getTime();
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  return Math.ceil(ms / DAY_MS);
}

/** 'CRM', 'CRM and WMS', 'CRM, WMS and Pulse'. Plain words for sentences. */
export function productListLabel(stack: Stack): string {
  const names = toStack(stack).map((id) => CATALOG.products[id].shortName);
  if (names.length <= 1) return names[0] ?? '';
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** 'per warehouse each year' for a per unit product, 'each month' for a tiered one (its price is for the tier). */
export function priceTermsLabel(product: ProductId, interval: BillingInterval): string {
  const period = interval === 'yearly' ? 'year' : 'month';
  const pricing = CATALOG.products[product];
  if (pricing.quantityFrom === 'flat') return `each ${period} for your whole team`;
  if (pricing.model === 'tiered') return `each ${period}`;
  return `per ${pricing.unit} each ${period}`;
}

/** 'Team: up to 15 users, $100 a month'. */
export function tierLabel(product: ProductId, tier: PriceTier): string {
  const pricing = CATALOG.products[product];
  return `${tier.name}: up to ${tier.upTo} ${pricing.unitPlural}, ${formatMoney(tier.monthlyCents, { trimZeroCents: true })} a month`;
}

/** '$6 per extra user'. null for a per unit product. */
export function extraUnitLabel(product: ProductId): string | null {
  const pricing = CATALOG.products[product];
  if (pricing.model !== 'tiered') return null;
  return `${formatMoney(pricing.unitMonthlyCents, { trimZeroCents: true })} per extra ${pricing.unit}`;
}

/** 'From $49 a month' (the smallest tier) or '$1,329 per warehouse a month'. */
export function startingPriceLabel(product: ProductId): string {
  const pricing = CATALOG.products[product];
  const first = pricing.tiers[0];
  if (pricing.model === 'tiered' && first) return `From ${formatMoney(first.monthlyCents, { trimZeroCents: true })} a month`;
  return `${formatMoney(pricing.unitMonthlyCents, { trimZeroCents: true })} per ${pricing.unit} a month`;
}
