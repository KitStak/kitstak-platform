/**
 * The Stripe adapter (docs/billing/CONTRACTS.md section 10.3). The ONLY file in the repo that imports
 * `stripe`, and the only one that knows Stripe object shapes. Everything else works with the
 * normalized `Gateway*` types.
 *
 * Rules kept here:
 *  - Lazy client, SDK default API version (no `apiVersion`), two network retries.
 *  - Prices are found by lookup key only, never by name. The old tier products are never matched.
 *  - Discounts live inside the prices (bundle prices, yearly prices). No coupon is ever applied here,
 *    so the Checkout promo code slot stays free. Prices are graduated tiers (catalog `priceSteps`), so a
 *    line's amount is read from the catalog with `lineCents`, never as unit amount x quantity.
 *  - Period dates are read from the subscription items when the subscription has none at the top
 *    level (newer API versions moved them). The invoice's subscription id is read the same way.
 *  - One card per plan: reading a subscription makes the customer's default card (set by the Billing
 *    Portal) the subscription's card when they differ. See `adoptCustomerCard`.
 */
import Stripe from 'stripe';
import {
  CATALOG,
  type BillingInterval,
  type PlanSelection,
  type PriceKey,
  type ProductId,
  allPriceKeys,
  isBundle,
  isBundledLine,
  isProductId,
  normalizeSelection,
  parsePriceKey,
  priceKey,
  quantityFor,
  lineCents,
} from '../catalog';
import { addInterval } from '../dates';
import type { PaymentMethodSummary } from '../plan-state';
import { quote } from '../quote';
import type { BillingConfig } from '../server/config';
import {
  type BillingAddress,
  type BillingGateway,
  type ChangePreview,
  GatewayAmountChangedError,
  GatewayCardError,
  type GatewayCheckoutSession,
  type GatewayEvent,
  type GatewayInvoice,
  type GatewayInvoiceLine,
  type GatewayItem,
  type GatewaySubscription,
  type GatewaySubscriptionStatus,
  type ProfileInput,
  WebhookSignatureError,
} from './types';

const PRICE_CACHE_MS = 10 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
/** A Stripe rule: a trial end must be at least 48 hours ahead. */
const MIN_TRIAL_AHEAD_MS = 48 * HOUR_MS;
/** Stripe takes at most 10 lookup keys per list call. */
const LOOKUP_CHUNK = 10;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRODUCT_ID_PREFIX = 'kitstak_';
const SUBSCRIPTION_EXPAND = ['default_payment_method', 'customer.invoice_settings.default_payment_method'];
/** Marks the invoice that bills the new period when a pause is ended early. Its value is the subscription id. */
const RESTART_MARK = 'kitstak_restart';

type Loose = Record<string, unknown>;

function loose(value: unknown): Loose {
  return value !== null && typeof value === 'object' ? (value as Loose) : {};
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** An id from a field that is either an id string or an expanded object. */
function idOf(value: unknown): string | null {
  return str(value) ?? str(loose(value).id);
}

function unix(date: Date): number {
  return Math.floor(date.getTime() / 1000);
}

function fromUnix(value: unknown): Date | null {
  const seconds = num(value);
  return seconds === null ? null : new Date(seconds * 1000);
}

function orgIdFrom(metadata: unknown): string | null {
  const id = str(loose(metadata).kitstak_org_id);
  return id && UUID_RE.test(id) ? id : null;
}

function toStripeAddress(address: BillingAddress | null): Stripe.AddressParam | undefined {
  if (!address) return undefined;
  return {
    line1: address.line1 ?? '',
    line2: address.line2 ?? '',
    city: address.city ?? '',
    state: address.state ?? '',
    postal_code: address.postalCode ?? '',
    country: address.country ?? '',
  };
}

function mapStatus(status: string): GatewaySubscriptionStatus {
  switch (status) {
    case 'trialing':
    case 'active':
    case 'past_due':
    case 'unpaid':
    case 'canceled':
    case 'incomplete':
      return status;
    case 'incomplete_expired':
      return 'canceled';
    // Stripe's own "paused" status means collection stopped with nothing paid: treat it as unpaid.
    default:
      return 'unpaid';
  }
}

function cardSummary(method: unknown): PaymentMethodSummary | null {
  const card = loose(loose(method).card);
  const last4 = str(card.last4);
  if (!last4) return null;
  return {
    brand: str(card.brand) ?? 'card',
    last4,
    expMonth: num(card.exp_month) ?? 0,
    expYear: num(card.exp_year) ?? 0,
  };
}

/** The price key of a Stripe price: its lookup key, else the metadata the setup script wrote. */
function priceKeyOf(price: unknown): PriceKey | null {
  const record = loose(price);
  const lookup = str(record.lookup_key);
  if (lookup && parsePriceKey(lookup)) return lookup as PriceKey;
  // A price that was replaced loses its lookup key. Its metadata still says what it is.
  const metadata = loose(record.metadata);
  const product = str(metadata.kitstak_module);
  const interval = str(metadata.kitstak_interval);
  if (product && isProductId(product) && (interval === 'monthly' || interval === 'yearly')) {
    return priceKey(product, interval, metadata.kitstak_bundle === 'true');
  }
  return null;
}

function productOfLine(line: unknown): ProductId | null {
  const pricing = loose(loose(line).pricing);
  const productId = str(loose(pricing.price_details).product);
  if (!productId || !productId.startsWith(PRODUCT_ID_PREFIX)) return null;
  const product = productId.slice(PRODUCT_ID_PREFIX.length);
  return isProductId(product) ? product : null;
}

function toInvoiceLine(line: unknown): GatewayInvoiceLine {
  const record = loose(line);
  const parent = loose(record.parent);
  const proration =
    loose(parent.subscription_item_details).proration === true ||
    loose(parent.invoice_item_details).proration === true ||
    record.proration === true;
  const amountCents = num(record.amount) ?? 0;
  const quantity = num(record.quantity) ?? 1;
  const decimal = Number(String(loose(record.pricing).unit_amount_decimal ?? ''));
  const unit = Number.isFinite(decimal) && decimal !== 0 ? Math.round(decimal) : quantity !== 0 ? Math.round(amountCents / quantity) : amountCents;
  return {
    description: str(record.description) ?? 'KitStak',
    product: productOfLine(line),
    quantity,
    unitCents: unit,
    amountCents,
    proration,
  };
}

function sumAmounts(list: unknown): number {
  if (!Array.isArray(list)) return 0;
  return list.reduce((sum: number, entry) => sum + (num(loose(entry).amount) ?? 0), 0);
}

function toInvoice(invoice: unknown): GatewayInvoice {
  const record = loose(invoice);
  const lineList = loose(record.lines).data;
  const lines = Array.isArray(lineList) ? lineList.map(toInvoiceLine) : [];
  const firstPeriod = Array.isArray(lineList) ? loose(loose(lineList.find((line) => !toInvoiceLine(line).proration) ?? lineList[0]).period) : {};
  const transitions = loose(record.status_transitions);
  const subscriptionDetails = loose(loose(record.parent).subscription_details);
  const status = str(record.status);
  const total = num(record.total) ?? 0;
  // `amount_due` is what the card is asked for. When it is below the total, credit paid the rest.
  const chargeAsked = num(record.amount_due);
  const creditAppliedCents = total > 0 && chargeAsked !== null ? Math.min(total, Math.max(0, total - chargeAsked)) : 0;
  return {
    id: str(record.id) ?? '',
    customerId: idOf(record.customer) ?? '',
    subscriptionId: idOf(subscriptionDetails.subscription) ?? idOf(record.subscription),
    number: str(record.number),
    status: status === 'open' || status === 'paid' || status === 'void' || status === 'uncollectible' ? status : 'draft',
    billingReason: str(record.billing_reason),
    subtotalCents: num(record.subtotal) ?? 0,
    discountCents: sumAmounts(record.total_discount_amounts),
    taxCents: Array.isArray(record.total_taxes) ? sumAmounts(record.total_taxes) : (num(record.tax) ?? 0),
    totalCents: num(record.total) ?? 0,
    amountPaidCents: num(record.amount_paid) ?? 0,
    amountDueCents: num(record.amount_remaining) ?? num(record.amount_due) ?? 0,
    lines,
    periodStart: fromUnix(firstPeriod.start) ?? fromUnix(record.period_start),
    periodEnd: fromUnix(firstPeriod.end) ?? fromUnix(record.period_end),
    issuedAt: fromUnix(transitions.finalized_at) ?? fromUnix(record.created) ?? new Date(0),
    paidAt: fromUnix(transitions.paid_at),
    attemptCount: num(record.attempt_count) ?? 0,
    nextPaymentAttempt: fromUnix(record.next_payment_attempt),
    lastErrorCode: null,
    paymentMethodLast4: cardSummary(record.default_payment_method)?.last4 ?? null,
    creditAppliedCents,
    refundedCents: Math.max(0, num(record.post_payment_credit_notes_amount) ?? 0),
  };
}

/** The next bill and the credit that is still waiting as unused time, read from an invoice preview. */
interface UpcomingFacts {
  readonly upcoming: NonNullable<GatewaySubscription['upcoming']>;
  /** Credit from decreases that Stripe holds as pending lines until the next invoice. */
  readonly pendingCreditCents: number;
}

/**
 * Reads Stripe's preview of the next invoice. A decrease made with `create_prorations` does not move
 * the customer balance at once: the unused time waits as negative lines on the next invoice. So the
 * credit a person has is the customer balance plus those waiting lines, and the next charge is the
 * preview's `amount_due`.
 */
export function upcomingFromPreview(preview: unknown): UpcomingFacts {
  const record = loose(preview);
  const invoice = toInvoice(preview);
  const total = num(record.total) ?? 0;
  const amountDue = Math.max(0, num(record.amount_due) ?? total);
  const prorationNet = invoice.lines.filter((line) => line.proration).reduce((sum, line) => sum + line.amountCents, 0);
  const pendingCreditCents = Math.max(0, -prorationNet);
  // The bill without the waiting credit lines: the plan price, minus a promo code, plus tax.
  const regular = total + pendingCreditCents;
  return {
    upcoming: {
      amountDueCents: amountDue,
      discountCents: invoice.discountCents,
      discountLabel: invoice.discountCents > 0 ? 'Promo code' : null,
      creditAppliedCents: Math.min(Math.max(0, regular), Math.max(0, regular - amountDue)),
    },
    pendingCreditCents,
  };
}

/** What a change will bill right now, read from Stripe's preview of it. */
export interface ChangeFacts {
  readonly lines: GatewayInvoiceLine[];
  /** The total of the invoice this change makes. Below 0 when the change hands back credit. */
  readonly totalCents: number;
  readonly taxCents: number;
  /** What the card is asked for now, after the customer's credit balance. Never below 0. */
  readonly dueTodayCents: number;
}

function waitingItemIdOf(line: unknown): string | null {
  const parent = loose(loose(line).parent);
  return idOf(loose(parent.subscription_item_details).invoice_item) ?? idOf(loose(parent.invoice_item_details).invoice_item);
}

/** One line as it counts toward the invoice total: its amount, minus its discounts, plus tax that is added on top. */
function lineNet(line: unknown): { net: number; tax: number } {
  const record = loose(line);
  const amount = num(record.amount) ?? 0;
  const discount = sumAmounts(record.discount_amounts);
  let added = 0;
  let tax = 0;
  for (const entry of Array.isArray(record.taxes) ? record.taxes : []) {
    const value = num(loose(entry).amount) ?? 0;
    tax += value;
    if (loose(entry).tax_behavior !== 'inclusive') added += value;
  }
  return { net: amount - discount + added, tax };
}

/**
 * Reads the preview of a change (found on the real Stripe sandbox). Stripe's preview lists every
 * invoice line that is waiting on the customer, also lines from before this change. But the invoice
 * that a change makes ("always invoice") holds only the lines of that change: the older lines stay
 * where they are until the next renewal. So a preview with older lines in it shows another amount
 * than the card is then charged.
 *
 * `waitingItemIds` are the invoice items that waited on the customer before the preview was asked
 * for. Their lines are left out and the amounts are worked out again from the lines that remain, so
 * the number a person confirms is the number on the invoice. With no older lines (the normal case:
 * this adapter no longer leaves any) Stripe's own totals are used as they are.
 */
export function changeFromPreview(preview: unknown, waitingItemIds: ReadonlySet<string>): ChangeFacts {
  const record = loose(preview);
  const list = loose(record.lines);
  const rawLines: unknown[] = Array.isArray(list.data) ? list.data : [];
  const isOlder = (line: unknown): boolean => {
    const id = waitingItemIdOf(line);
    return id !== null && waitingItemIds.has(id);
  };
  if (!rawLines.some(isOlder)) {
    const invoice = toInvoice(preview);
    const total = invoice.totalCents;
    return {
      lines: [...invoice.lines],
      totalCents: total,
      taxCents: invoice.taxCents,
      dueTodayCents: total > 0 ? Math.max(0, num(record.amount_due) ?? total) : 0,
    };
  }
  // The amounts below need every line. A preview page holds the first lines only.
  if (list.has_more === true) throw new Error('Too many invoice lines are waiting on this customer to price a change.');
  const kept = rawLines.filter((line) => !isOlder(line));
  let total = 0;
  let tax = 0;
  for (const line of kept) {
    const part = lineNet(line);
    total += part.net;
    tax += part.tax;
  }
  // A negative starting balance is credit the customer holds. Stripe takes it off the invoice.
  const balance = num(record.starting_balance) ?? 0;
  return {
    lines: kept.map(toInvoiceLine),
    totalCents: total,
    taxCents: tax,
    dueTodayCents: total > 0 ? Math.max(0, total + balance) : 0,
  };
}

function toSubscription(subscription: unknown, facts: UpcomingFacts | null = null): GatewaySubscription {
  const record = loose(subscription);
  const itemList = loose(record.items).data;
  const rawItems: unknown[] = Array.isArray(itemList) ? itemList : [];
  const items: GatewayItem[] = [];
  let interval: BillingInterval = 'monthly';
  let periodStart: number | null = num(record.current_period_start);
  let periodEnd: number | null = num(record.current_period_end);
  const topLevelPeriod = periodStart !== null && periodEnd !== null;

  for (const raw of rawItems) {
    const item = loose(raw);
    const price = loose(item.price);
    if (loose(price.recurring).interval === 'year') interval = 'yearly';
    if (!topLevelPeriod) {
      const start = num(item.current_period_start);
      const end = num(item.current_period_end);
      if (start !== null) periodStart = periodStart === null ? start : Math.min(periodStart, start);
      if (end !== null) periodEnd = periodEnd === null ? end : Math.max(periodEnd, end);
    }
    const key = priceKeyOf(price);
    const parsed = key ? parsePriceKey(key) : null;
    if (!key || !parsed) continue;
    const quantity = num(item.quantity) ?? 1;
    // `stripe:setup check` keeps Stripe's steps equal to the catalog's, so the catalog is the amount.
    const amountCents = lineCents(parsed.product, quantity, parsed.interval, parsed.bundle);
    items.push({
      id: str(item.id) ?? '',
      priceKey: key,
      priceId: str(price.id) ?? '',
      product: parsed.product,
      quantity,
      unitCents: quantity > 0 ? Math.round(amountCents / quantity) : amountCents,
      amountCents,
    });
  }

  const customer = loose(record.customer);
  const customerDefault = loose(customer.invoice_settings).default_payment_method;
  // The card that will be charged: the subscription's own, else the customer's default.
  const paymentMethod = cardSummary(record.default_payment_method) ?? cardSummary(customerDefault);

  const pause = record.pause_collection ? loose(record.pause_collection) : null;
  // A pause with no end date (set by hand in the dashboard) still counts as paused.
  const pauseResumesAt = pause ? (fromUnix(pause.resumes_at) ?? new Date(Date.UTC(9999, 11, 31))) : null;

  const created = fromUnix(record.created) ?? new Date(0);
  return {
    id: str(record.id) ?? '',
    customerId: idOf(record.customer) ?? '',
    orgId: orgIdFrom(record.metadata),
    status: mapStatus(str(record.status) ?? ''),
    interval,
    items,
    currentPeriodStart: fromUnix(periodStart) ?? created,
    currentPeriodEnd: fromUnix(periodEnd) ?? created,
    trialEnd: fromUnix(record.trial_end),
    cancelAtPeriodEnd: record.cancel_at_period_end === true,
    cancelAt: fromUnix(record.cancel_at),
    canceledAt: fromUnix(record.canceled_at),
    endedAt: fromUnix(record.ended_at),
    pauseResumesAt,
    paymentMethod,
    latestInvoiceId: idOf(record.latest_invoice),
    // A negative Stripe customer balance is credit. Unused time that waits for the next invoice counts too.
    creditBalanceCents: Math.max(0, -(num(customer.balance) ?? 0)) + (facts?.pendingCreditCents ?? 0),
    upcoming: facts?.upcoming ?? null,
  };
}

function isMissing(error: unknown): boolean {
  const record = loose(error);
  return record.code === 'resource_missing' || record.statusCode === 404;
}

function asCardError(error: unknown): GatewayCardError | null {
  const record = loose(error);
  // The bank wants the person to approve the charge (3D Secure). The card could not be charged now.
  if (record.code === 'invoice_payment_intent_requires_action' || record.code === 'authentication_required') {
    return new GatewayCardError('The bank needs the card holder to approve this payment.', 'authentication_required');
  }
  if (record.type === 'StripeCardError' || record.code === 'card_declined' || str(record.decline_code)) {
    return new GatewayCardError('The card was declined.', str(record.decline_code) ?? str(record.code));
  }
  return null;
}

function discountSentence(selection: PlanSelection): string {
  const bundle = isBundle(selection.products);
  const yearly = selection.interval === 'yearly';
  const base = 'Cancel any time in Billing. Your data stays yours.';
  if (bundle && yearly) return `These prices already include your yearly and bundle discounts. ${base}`;
  if (bundle) return `These prices already include your bundle discount. ${base}`;
  if (yearly) return `These prices already include your yearly discount. ${base}`;
  return base;
}

export function createStripeGateway(config: BillingConfig, deps?: { client?: Stripe; now?: () => Date }): BillingGateway {
  const now = deps?.now ?? (() => new Date());
  let client: Stripe | null = deps?.client ?? null;

  function stripe(): Stripe {
    if (client) return client;
    if (!config.stripeSecretKey) throw new Error('STRIPE_SECRET_KEY is not set.');
    client = new Stripe(config.stripeSecretKey, {
      maxNetworkRetries: 2,
      appInfo: { name: 'KitStak Portal' },
      // STRIPE_HTTP_CLIENT=fetch makes the SDK use fetch, which follows HTTPS_PROXY when Node runs
      // with NODE_USE_ENV_PROXY=1. Only needed behind a proxy (cloud dev containers). Unset in production.
      ...(process.env.STRIPE_HTTP_CLIENT === 'fetch' ? { httpClient: Stripe.createFetchHttpClient() } : {}),
    });
    return client;
  }

  let prices: { at: number; byKey: Map<string, string> } | null = null;

  async function priceIds(): Promise<Map<string, string>> {
    if (prices && now().getTime() - prices.at < PRICE_CACHE_MS) return prices.byKey;
    const keys = allPriceKeys();
    const byKey = new Map<string, string>();
    for (let index = 0; index < keys.length; index += LOOKUP_CHUNK) {
      const page = await stripe().prices.list({
        lookup_keys: keys.slice(index, index + LOOKUP_CHUNK),
        active: true,
        limit: 100,
      });
      for (const price of page.data) {
        if (price.lookup_key) byKey.set(price.lookup_key, price.id);
      }
    }
    prices = { at: now().getTime(), byKey };
    return byKey;
  }

  async function priceIdFor(key: PriceKey): Promise<string> {
    let id = (await priceIds()).get(key);
    if (!id) {
      // The price may have been made since the cache was filled. Look once more.
      prices = null;
      id = (await priceIds()).get(key);
    }
    if (!id) {
      process.stderr.write(`[kitstak-billing] Stripe has no active price with lookup key ${key}. Run stripe:setup check.\n`);
      throw new Error(`Missing Stripe price: ${key}`);
    }
    return id;
  }

  async function retrieveSubscription(id: string): Promise<Stripe.Subscription | null> {
    try {
      return await stripe().subscriptions.retrieve(id, { expand: SUBSCRIPTION_EXPAND });
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  /**
   * Keeps one card per plan. Checkout saves the card on the subscription. The Billing Portal's
   * "update payment method" flow saves the new card as the customer's default, and Stripe charges the
   * subscription's own card first. So when the two differ, the customer's default (the newer choice)
   * becomes the subscription's card. Without this, a renewal would still charge the old card.
   */
  async function adoptCustomerCard(subscription: Stripe.Subscription): Promise<Stripe.Subscription> {
    const record = loose(subscription);
    const status = str(record.status);
    if (status === 'canceled' || status === 'incomplete_expired') return subscription;
    const customerDefault = idOf(loose(loose(record.customer).invoice_settings).default_payment_method);
    if (!customerDefault || customerDefault === idOf(record.default_payment_method)) return subscription;
    try {
      return await stripe().subscriptions.update(subscription.id, {
        default_payment_method: customerDefault,
        expand: SUBSCRIPTION_EXPAND,
      });
    } catch {
      // The read still answers with what Stripe has. The next sync tries again.
      process.stderr.write(`[kitstak-billing] could not set the new card on subscription ${subscription.id}\n`);
      return subscription;
    }
  }

  /**
   * Asks Stripe what the next invoice will charge. null when no invoice is coming (the plan ended, is
   * set to end, or is paused) or when Stripe cannot say; screens then fall back to the plan price.
   */
  async function upcomingFor(subscription: Stripe.Subscription): Promise<UpcomingFacts | null> {
    const record = loose(subscription);
    const status = str(record.status);
    const billable = status === 'trialing' || status === 'active' || status === 'past_due';
    if (!billable || record.cancel_at_period_end === true || record.cancel_at || record.pause_collection) return null;
    const customerId = idOf(record.customer);
    if (!customerId) return null;
    try {
      const preview = await stripe().invoices.createPreview({ customer: customerId, subscription: subscription.id });
      // No amount, no answer. A missing number must never be shown as "$0.00".
      if (num(loose(preview).amount_due) === null && num(loose(preview).total) === null) return null;
      return upcomingFromPreview(preview);
    } catch (error) {
      process.stderr.write(
        `[kitstak-billing] could not preview the next invoice of ${subscription.id}: ${str(loose(error).code) ?? 'error'}\n`,
      );
      return null;
    }
  }

  /** The normalized subscription with its credit and its next bill. */
  async function full(subscription: Stripe.Subscription): Promise<GatewaySubscription> {
    return toSubscription(subscription, await upcomingFor(subscription));
  }

  /** The full item list for an update: swaps, quantity changes, new items and removed items. */
  async function itemParams(
    subscription: Stripe.Subscription,
    selection: PlanSelection,
  ): Promise<{ id?: string; price?: string; quantity?: number; deleted?: boolean }[]> {
    const existing = new Map<ProductId, string>();
    const unknownItems: string[] = [];
    for (const item of subscription.items.data) {
      const key = priceKeyOf(item.price);
      const parsed = key ? parsePriceKey(key) : null;
      if (parsed) existing.set(parsed.product, item.id);
      else unknownItems.push(item.id);
    }
    const out: { id?: string; price?: string; quantity?: number; deleted?: boolean }[] = [];
    for (const product of selection.products) {
      const price = await priceIdFor(priceKey(product, selection.interval, isBundledLine(product, selection)));
      const quantity = quantityFor(product, selection);
      const id = existing.get(product);
      out.push(id ? { id, price, quantity } : { price, quantity });
    }
    for (const [product, id] of existing) {
      if (!selection.products.includes(product)) out.push({ id, deleted: true });
    }
    // Items we do not know were not put there by KitStak. Leave them alone.
    void unknownItems;
    return out;
  }

  /**
   * The server prorates a credit from a date up to one day ahead (full days left only, see
   * `proration.ts`). If Stripe refuses a proration date in the future, the adapter uses a date in the
   * past that keeps the two rules that matter: it is the same for a preview and for the change that
   * follows it, and it never hands back more than a charge at the same moment would have billed. That
   * date is the start of the current hour, but never before the whole day date a charge would use.
   */
  let futureProrationRefused = false;

  function pastDateFor(date: Date): Date {
    const at = now().getTime();
    if (date.getTime() <= at) return date;
    const hour = Math.floor(at / HOUR_MS) * HOUR_MS;
    return new Date(Math.max(hour, date.getTime() - 24 * HOUR_MS));
  }

  function isProrationDateError(error: unknown): boolean {
    const record = loose(error);
    const param = str(record.param) ?? '';
    return param.includes('proration_date') || /proration[ _]date/i.test(str(record.message) ?? '');
  }

  async function withProrationDate<T>(date: Date, run: (used: Date) => Promise<T>): Promise<T> {
    const future = date.getTime() > now().getTime();
    if (!future) return run(date);
    if (futureProrationRefused) return run(pastDateFor(date));
    try {
      return await run(date);
    } catch (error) {
      if (!isProrationDateError(error)) throw error;
      futureProrationRefused = true;
      process.stderr.write('[kitstak-billing] Stripe refused a proration date in the future. Credits now count from the start of the hour.\n');
      return run(pastDateFor(date));
    }
  }

  /** The invoice items that wait on the customer right now. Their lines are not part of a change. */
  async function waitingItemIds(customerId: string): Promise<Set<string>> {
    const ids = new Set<string>();
    const page = await stripe().invoiceItems.list({ customer: customerId, pending: true, limit: 100 });
    for (const item of page.data) ids.add(item.id);
    return ids;
  }

  /**
   * True when a change starts a new paid period today: the billing period itself changes (monthly to
   * yearly or back) on a plan that has been paid for.
   *
   * Found on the real Stripe sandbox: Stripe no longer starts a new period by itself when the price
   * interval changes (its "flexible" billing mode keeps the old renewal day). Left alone, a switch to
   * yearly on day 10 billed "the rest of a year that began 10 days ago", and the confirm panel, the
   * next charge date and the receipt all said something else. So the adapter asks for the new period
   * in so many words (`billing_cycle_anchor: now`): the new month or year starts today and is billed
   * in full, and the unused part of the old one comes off. Inside a free trial nothing has been paid
   * and the first charge stays on the day the trial ends, so nothing restarts there.
   */
  function restartsPeriod(current: GatewaySubscription, selection: PlanSelection): boolean {
    const trialing = current.status === 'trialing' && current.trialEnd !== null;
    return selection.interval !== current.interval && !trialing;
  }

  async function preview(subscription: Stripe.Subscription, selection: PlanSelection, askedDate: Date): Promise<ChangePreview> {
    const current = toSubscription(subscription);
    const items = await itemParams(subscription, selection);
    // Asked before the preview, so the preview's own new lines can never be mistaken for older ones.
    const waiting = await waitingItemIds(current.customerId);
    const restart = restartsPeriod(current, selection);
    let prorationDate = askedDate;
    let upcoming: unknown;
    if (restart) {
      // Stripe takes no proration date together with a new period: it counts the unused time from
      // the moment of the call. `applyChange` checks the amount again right before it charges.
      prorationDate = new Date(Math.floor(now().getTime() / 1000) * 1000);
      upcoming = await stripe().invoices.createPreview({
        customer: current.customerId,
        subscription: subscription.id,
        subscription_details: { items, billing_cycle_anchor: { type: 'now' }, proration_behavior: 'always_invoice' },
      });
    } else {
      upcoming = await withProrationDate(askedDate, (used) => {
        prorationDate = used;
        return stripe().invoices.createPreview({
          customer: current.customerId,
          subscription: subscription.id,
          subscription_details: {
            items,
            proration_date: unix(used),
            proration_behavior: 'always_invoice',
          },
        });
      });
    }
    const change = changeFromPreview(upcoming, waiting);
    const total = change.totalCents;
    const dueToday = change.dueTodayCents;
    const oldRecurring = current.items.reduce((sum, item) => sum + item.amountCents, 0);
    const newRecurring = quote(selection).totalCents;
    const intervalChanged = selection.interval !== current.interval;
    const trialing = current.status === 'trialing' && current.trialEnd !== null;
    return {
      dueTodayCents: dueToday,
      creditCents: total < 0 ? -total : 0,
      newRecurringCents: newRecurring,
      recurringDeltaCents: newRecurring - oldRecurring,
      nextChargeAt: trialing && current.trialEnd
        ? current.trialEnd
        : intervalChanged
          ? // A new period starts at the moment of the change.
            addInterval(now(), selection.interval)
          : current.currentPeriodEnd,
      prorationDate,
      lines: change.lines,
      taxCents: change.taxCents,
      proratedCents: total > 0 ? total : 0,
      creditAppliedCents: total > 0 ? total - dueToday : 0,
    };
  }

  /**
   * The safety net under a change that starts a new period. Its unused time is counted from the
   * moment Stripe gets the call, so one second after the last preview the invoice can come out a cent
   * higher. A person is never charged more than the amount they confirmed: whatever the invoice
   * asked on top is sent straight back to the card with a credit note on that invoice.
   */
  async function refundAnyExcess(updated: Stripe.Subscription, confirmedTotalCents: number): Promise<void> {
    const invoiceId = idOf(loose(updated).latest_invoice);
    if (!invoiceId) return;
    try {
      const invoice = loose(await stripe().invoices.retrieve(invoiceId));
      const excess = (num(invoice.total) ?? 0) - confirmedTotalCents;
      const paid = num(invoice.amount_paid) ?? 0;
      if (invoice.status !== 'paid' || excess <= 0 || paid <= 0) return;
      const back = Math.min(excess, paid);
      await stripe().creditNotes.create({ invoice: invoiceId, amount: back, refund_amount: back, reason: 'order_change' });
      process.stderr.write(`[kitstak-billing] invoice ${invoiceId} came out ${String(excess)} cents above the confirmed amount. ${String(back)} cents were refunded.\n`);
    } catch (error) {
      // Loud on purpose: a person may have paid a cent or two more than they confirmed.
      process.stderr.write(
        `[kitstak-billing] COULD NOT CHECK THE AMOUNT of invoice ${invoiceId} against the confirmed amount: ${str(loose(error).message) ?? 'error'}\n`,
      );
    }
  }

  /** Drops an invoice that must not stay collectable: a draft is deleted, an open one is voided. */
  async function dropInvoice(invoiceId: string): Promise<void> {
    try {
      const status = str(loose(await stripe().invoices.retrieve(invoiceId)).status);
      if (status === 'draft') await stripe().invoices.del(invoiceId);
      else if (status === 'open') await stripe().invoices.voidInvoice(invoiceId);
    } catch {
      process.stderr.write(`[kitstak-billing] could not drop invoice ${invoiceId}. Void it by hand in Stripe.\n`);
    }
  }

  /**
   * Bills the new period of a plan that is started again in the middle of a pause, before the pause
   * is lifted. Throws `GatewayCardError`, and leaves nothing open, when the card cannot be charged.
   *
   * Why this is done by hand (found on the real Stripe sandbox): while collection is paused Stripe
   * keeps making the invoice of each period and drops it, and from then on it counts that period as
   * billed. Asking Stripe for a new period with no proration made no invoice at all, and asking for
   * one with proration billed only the days after the dropped period. Both gave the month away. So
   * the invoice for the new period is made here from the subscription's own prices and quantities,
   * and paid, and only then is the pause lifted. The invoice carries a mark, so a second try after a
   * failure between the two steps finds it and does not bill again.
   */
  async function billRestart(subscription: Stripe.Subscription): Promise<void> {
    const record = loose(subscription);
    const current = toSubscription(subscription);
    const start = now();
    const end = addInterval(start, current.interval);

    const recent = await stripe().invoices.list({ customer: current.customerId, limit: 20 });
    for (const invoice of recent.data) {
      const entry = loose(invoice);
      if (loose(entry.metadata)[RESTART_MARK] !== subscription.id) continue;
      // An older pause of the same plan has its own invoice. Only one of this pause counts.
      if ((num(entry.created) ?? 0) < unix(current.currentPeriodStart)) continue;
      if (entry.status === 'paid') return;
      if (invoice.id && (entry.status === 'draft' || entry.status === 'open')) await dropInvoice(invoice.id);
    }

    const rawItems: unknown[] = Array.isArray(loose(record.items).data) ? (loose(record.items).data as unknown[]) : [];
    const billable = rawItems.filter((raw) => priceKeyOf(loose(raw).price) !== null);
    if (billable.length === 0) throw new Error('The plan has no items to bill.');
    // A promo code on the plan keeps counting.
    const discounts = (Array.isArray(record.discounts) ? record.discounts : [])
      .map((entry) => idOf(entry))
      .filter((id): id is string => id !== null)
      .map((id) => ({ discount: id }));
    const orgId = orgIdFrom(record.metadata);
    const draft = await stripe().invoices.create({
      customer: current.customerId,
      subscription: subscription.id,
      collection_method: 'charge_automatically',
      // Paid right below, by this code. Stripe must not finalize or retry it by itself.
      auto_advance: false,
      automatic_tax: { enabled: config.automaticTax },
      ...(discounts.length > 0 ? { discounts } : {}),
      metadata: { [RESTART_MARK]: subscription.id, ...(orgId ? { kitstak_org_id: orgId } : {}) },
    });
    if (!draft.id) throw new Error('Stripe returned an invoice with no id.');
    try {
      for (const raw of billable) {
        const item = loose(raw);
        const price = loose(item.price);
        const product = idOf(price.product);
        const key = priceKeyOf(price);
        const parsed = key ? parsePriceKey(key) : null;
        if (!product || !parsed) throw new Error('A plan item has no price to bill.');
        // A tiered price has no unit amount: bill the line amount once, and name the count.
        const quantity = num(item.quantity) ?? 1;
        const pricing = CATALOG.products[parsed.product];
        // Bound to this draft, so a line can never slip onto another invoice.
        await stripe().invoiceItems.create({
          customer: current.customerId,
          invoice: draft.id,
          quantity: 1,
          description: `${pricing.name} (${quantity} ${quantity === 1 ? pricing.unit : pricing.unitPlural})`,
          price_data: {
            currency: str(price.currency) ?? 'usd',
            product,
            unit_amount: lineCents(parsed.product, quantity, parsed.interval, parsed.bundle),
          },
          period: { start: unix(start), end: unix(end) },
        });
      }
      await stripe().invoices.finalizeInvoice(draft.id, { auto_advance: false });
      const method = idOf(record.default_payment_method) ?? idOf(loose(loose(record.customer).invoice_settings).default_payment_method);
      const paid = await stripe().invoices.pay(draft.id, method ? { payment_method: method } : {});
      if (loose(paid).status !== 'paid') throw new GatewayCardError('The card was declined.', null);
    } catch (error) {
      await dropInvoice(draft.id);
      if (error instanceof GatewayCardError) throw error;
      const cardError = asCardError(error);
      if (cardError) throw cardError;
      throw error;
    }
  }

  const gateway: BillingGateway = {
    kind: 'stripe',

    async ensureCustomer({ orgId, existingCustomerId, profile }) {
      if (existingCustomerId) {
        try {
          const existing = await stripe().customers.retrieve(existingCustomerId);
          if (!loose(existing).deleted && orgIdFrom(loose(existing).metadata) === orgId) {
            await gateway.updateCustomer(existingCustomerId, profile);
            return { customerId: existingCustomerId };
          }
        } catch (error) {
          if (!isMissing(error)) throw error;
        }
      }
      const address = toStripeAddress(profile.address);
      const created = await stripe().customers.create({
        name: profile.name,
        email: profile.email,
        ...(address ? { address } : {}),
        metadata: { kitstak_org_id: orgId },
      });
      if (profile.taxId) {
        try {
          await stripe().customers.createTaxId(created.id, {
            type: profile.taxId.type as Stripe.CustomerCreateTaxIdParams['type'],
            value: profile.taxId.value,
          });
        } catch {
          // A tax ID Stripe cannot read must not block checkout. The pay page collects it again.
        }
      }
      return { customerId: created.id };
    },

    async updateCustomer(customerId, profile) {
      const address = toStripeAddress(profile.address);
      await stripe().customers.update(customerId, {
        // An empty email or name means "leave it as it is".
        ...(profile.name ? { name: profile.name } : {}),
        ...(profile.email ? { email: profile.email } : {}),
        ...(address ? { address } : {}),
      });
      const existing = await stripe().customers.listTaxIds(customerId, { limit: 20 });
      const wanted = profile.taxId;
      const same = wanted
        ? existing.data.some((taxId) => taxId.type === wanted.type && taxId.value === wanted.value)
        : existing.data.length === 0;
      if (same) return;
      if (wanted) {
        // Create first: if Stripe refuses the new one, the old one is still there.
        await stripe().customers.createTaxId(customerId, {
          type: wanted.type as Stripe.CustomerCreateTaxIdParams['type'],
          value: wanted.value,
        });
      }
      for (const taxId of existing.data) await stripe().customers.deleteTaxId(customerId, taxId.id);
    },

    async createCheckoutSession({ orgId, customerId, selection: rawSelection, trialEnd, successUrl, cancelUrl }) {
      const selection = normalizeSelection(rawSelection);
      const lineItems: { price: string; quantity: number }[] = [];
      for (const product of selection.products) {
        lineItems.push({
          price: await priceIdFor(priceKey(product, selection.interval, isBundledLine(product, selection))),
          quantity: quantityFor(product, selection),
        });
      }
      const passTrial = trialEnd !== null && trialEnd.getTime() - now().getTime() >= MIN_TRIAL_AHEAD_MS;
      const session = await stripe().checkout.sessions.create({
        mode: 'subscription',
        customer: customerId,
        client_reference_id: orgId,
        line_items: lineItems,
        subscription_data: {
          ...(passTrial && trialEnd ? { trial_end: unix(trialEnd) } : {}),
          metadata: { kitstak_org_id: orgId },
        },
        allow_promotion_codes: true,
        payment_method_collection: 'always',
        billing_address_collection: 'auto',
        automatic_tax: { enabled: config.automaticTax },
        tax_id_collection: { enabled: true },
        customer_update: { name: 'auto', address: 'auto' },
        custom_text: { submit: { message: discountSentence(selection) } },
        metadata: { kitstak_org_id: orgId },
        success_url: successUrl,
        cancel_url: cancelUrl,
      });
      if (!session.url) throw new Error('Stripe returned a checkout session with no URL.');
      return { id: session.id, url: session.url };
    },

    async getCheckoutSession(id): Promise<GatewayCheckoutSession | null> {
      try {
        const session = await stripe().checkout.sessions.retrieve(id);
        const record = loose(session);
        const reference = str(record.client_reference_id);
        const status = str(record.status);
        return {
          id: session.id,
          orgId: orgIdFrom(record.metadata) ?? (reference && UUID_RE.test(reference) ? reference : null),
          status: status === 'complete' || status === 'expired' ? status : 'open',
          customerId: idOf(record.customer),
          subscriptionId: idOf(record.subscription),
          url: str(record.url),
        };
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },

    async expireOpenCheckoutSessions(customerId) {
      const open = await stripe().checkout.sessions.list({ customer: customerId, status: 'open', limit: 100 });
      let closed = 0;
      for (const session of open.data) {
        try {
          await stripe().checkout.sessions.expire(session.id);
          closed += 1;
        } catch {
          // It was paid or it closed a moment ago. The second subscription guard in sync handles a paid one.
        }
      }
      return closed;
    },

    async cancelAndRefund(subscriptionId) {
      const subscription = await retrieveSubscription(subscriptionId);
      if (!subscription) return { refundedCents: 0 };
      const record = loose(subscription);
      const invoiceId = idOf(record.latest_invoice);
      const status = str(record.status);
      if (status !== 'canceled' && status !== 'incomplete_expired') {
        // No final invoice and no proration: the whole payment goes back below.
        await stripe().subscriptions.cancel(subscriptionId, { invoice_now: false, prorate: false });
      }
      if (!invoiceId) return { refundedCents: 0 };
      const invoice = loose(await stripe().invoices.retrieve(invoiceId));
      if (invoice.status === 'open') {
        await stripe().invoices.voidInvoice(invoiceId);
        return { refundedCents: 0 };
      }
      const paid = (num(invoice.amount_paid) ?? 0) - (num(invoice.post_payment_credit_notes_amount) ?? 0);
      if (invoice.status !== 'paid' || paid <= 0) return { refundedCents: 0 };
      // A credit note with a refund sends the money back to the card and shows on the invoice.
      await stripe().creditNotes.create({ invoice: invoiceId, amount: paid, refund_amount: paid, reason: 'duplicate' });
      return { refundedCents: paid };
    },

    async cancelNow(subscriptionId) {
      const subscription = await retrieveSubscription(subscriptionId);
      if (!subscription) throw new Error('Stripe subscription not found.');
      const status = str(loose(subscription).status);
      if (status !== 'canceled' && status !== 'incomplete_expired') {
        // No final invoice and no proration. Stripe stops collecting the open invoices of a canceled
        // subscription by itself; voiding them below makes that final and shows it on the invoice.
        await stripe().subscriptions.cancel(subscriptionId, { invoice_now: false, prorate: false });
      }
      // Every open invoice of this subscription is dropped, not only the latest one, so no older
      // bill can be collected after the customer was told "we will not charge it".
      let voidedCents = 0;
      const open = await stripe().invoices.list({ subscription: subscriptionId, status: 'open', limit: 20 });
      for (const invoice of open.data) {
        if (!invoice.id) continue;
        voidedCents += Math.max(0, num(loose(invoice).amount_remaining) ?? num(loose(invoice).amount_due) ?? 0);
        await stripe().invoices.voidInvoice(invoice.id);
      }
      const ended = await retrieveSubscription(subscriptionId);
      if (!ended) throw new Error('Stripe subscription not found.');
      return { subscription: await full(ended), voidedCents };
    },

    async createPaymentUpdateSession({ customerId, returnUrl }) {
      const session = await stripe().billingPortal.sessions.create({
        customer: customerId,
        return_url: returnUrl,
        ...(config.stripePortalConfigurationId ? { configuration: config.stripePortalConfigurationId } : {}),
        flow_data: {
          type: 'payment_method_update',
          after_completion: { type: 'redirect', redirect: { return_url: returnUrl } },
        },
      });
      return { url: session.url };
    },

    async getSubscription(id) {
      const subscription = await retrieveSubscription(id);
      return subscription ? full(await adoptCustomerCard(subscription)) : null;
    },

    async findSubscriptionForCustomer(customerId) {
      const page = await stripe().subscriptions.list({
        customer: customerId,
        status: 'all',
        limit: 20,
        expand: ['data.default_payment_method'],
      });
      // Only subscriptions KitStak made carry the org id. Anything else on the customer is not ours.
      const ours = page.data.map((entry) => toSubscription(entry)).filter((subscription) => subscription.orgId !== null);
      return ours.find((subscription) => subscription.status !== 'canceled') ?? ours[0] ?? null;
    },

    async previewChange({ subscriptionId, selection, prorationDate }) {
      const subscription = await retrieveSubscription(subscriptionId);
      if (!subscription) throw new Error('Stripe subscription not found.');
      return preview(subscription, normalizeSelection(selection), prorationDate);
    },

    async applyChange({ subscriptionId, selection: rawSelection, prorationDate, expectedDueTodayCents }) {
      const selection = normalizeSelection(rawSelection);
      const subscription = await retrieveSubscription(subscriptionId);
      if (!subscription) throw new Error('Stripe subscription not found.');
      const before = toSubscription(subscription);
      const restart = restartsPeriod(before, selection);
      const planned = await preview(subscription, selection, prorationDate);
      // A change that starts a new period has no fixed date to count from, so its amount can move
      // with the clock. If it moved since the person confirmed, nothing is charged: they see the new
      // amount first.
      if (restart && expectedDueTodayCents !== undefined && planned.dueTodayCents !== Math.round(expectedDueTodayCents)) {
        throw new GatewayAmountChangedError();
      }
      const items = await itemParams(subscription, selection);
      // Every change that prorates anything makes its invoice now (found on the real Stripe sandbox).
      // An increase is charged now. A decrease makes an invoice with a total below zero, and Stripe
      // puts that amount on the customer's credit balance at once, where every later invoice uses it.
      // Before, a decrease left its credit as lines that waited for the next renewal. A change made
      // after it was then previewed with that credit and charged without it: the card was asked for
      // more than the person had confirmed. Nothing is left waiting now. A change of billing period
      // always makes an invoice too, so it must be paid or not happen.
      const invoiceNow =
        planned.dueTodayCents > 0 ||
        planned.creditCents > 0 ||
        selection.interval !== before.interval ||
        planned.lines.some((line) => line.proration);
      let updated: Stripe.Subscription;
      try {
        updated = await stripe().subscriptions.update(subscriptionId, {
          items,
          ...(restart
            ? // The new month or year starts today (see `restartsPeriod`).
              { billing_cycle_anchor: { type: 'now' as const } }
            : // The date the preview above really used, so the invoice equals the preview to the cent.
              { proration_date: unix(planned.prorationDate) }),
          proration_behavior: invoiceNow ? 'always_invoice' : 'create_prorations',
          // With this, a declined card changes nothing: the update waits and is then dropped.
          ...(invoiceNow ? { payment_behavior: 'pending_if_incomplete' as const } : {}),
          expand: SUBSCRIPTION_EXPAND,
        });
      } catch (error) {
        const cardError = asCardError(error);
        if (cardError) throw cardError;
        throw error;
      }
      if (loose(updated).pending_update) {
        // The payment did not go through. Void the invoice so the waiting update is dropped now.
        const invoiceId = idOf(loose(updated).latest_invoice);
        if (invoiceId) {
          try {
            await stripe().invoices.voidInvoice(invoiceId);
          } catch {
            // Stripe drops the waiting update by itself within a day.
          }
        }
        throw new GatewayCardError('The card was declined.', null);
      }
      if (restart) {
        await refundAnyExcess(updated, planned.creditCents > 0 ? -planned.creditCents : planned.proratedCents);
        const fresh = await retrieveSubscription(subscriptionId);
        if (fresh) updated = fresh;
      }
      return full(updated);
    },

    async setCancelAtPeriodEnd(subscriptionId, cancel) {
      const updated = await stripe().subscriptions.update(subscriptionId, {
        cancel_at_period_end: cancel,
        expand: SUBSCRIPTION_EXPAND,
      });
      return full(updated);
    },

    async pause(subscriptionId, resumesAt) {
      const updated = await stripe().subscriptions.update(subscriptionId, {
        pause_collection: { behavior: 'void', resumes_at: unix(resumesAt) },
        expand: SUBSCRIPTION_EXPAND,
      });
      return full(updated);
    },

    async resume(subscriptionId, options) {
      if (options?.billNow) {
        // The paid time ran out during the pause: bill a new period today, then start it today.
        const paused = await retrieveSubscription(subscriptionId);
        if (!paused) throw new Error('Stripe subscription not found.');
        if (!loose(paused).pause_collection) return full(paused);
        await billRestart(paused);
        const restarted = await stripe().subscriptions.update(subscriptionId, {
          pause_collection: '',
          // The new period starts now. Its invoice was made and paid above, so Stripe makes none.
          billing_cycle_anchor: { type: 'now' },
          proration_behavior: 'none',
          expand: SUBSCRIPTION_EXPAND,
        });
        return full(restarted);
      }
      const updated = await stripe().subscriptions.update(subscriptionId, {
        pause_collection: '',
        expand: SUBSCRIPTION_EXPAND,
      });
      return full(updated);
    },

    async payLatestInvoice(subscriptionId) {
      const subscription = await retrieveSubscription(subscriptionId);
      if (!subscription) throw new Error('Stripe subscription not found.');
      const invoiceId = idOf(loose(subscription).latest_invoice);
      if (!invoiceId) throw new Error('There is no invoice to pay.');
      const invoice = await stripe().invoices.retrieve(invoiceId);
      if (invoice.status !== 'open') return toInvoice(invoice);

      // A card saved through the Billing Portal becomes the customer's default. Pay with that one,
      // and make it the subscription's card so renewals use it too.
      const customerDefault = idOf(loose(loose(loose(subscription).customer).invoice_settings).default_payment_method);
      const subscriptionDefault = idOf(loose(subscription).default_payment_method);
      try {
        const paid = await stripe().invoices.pay(invoiceId, customerDefault ? { payment_method: customerDefault } : {});
        if (customerDefault && customerDefault !== subscriptionDefault) {
          await stripe().subscriptions.update(subscriptionId, { default_payment_method: customerDefault });
        }
        return toInvoice(paid);
      } catch (error) {
        const cardError = asCardError(error);
        if (cardError?.declineCode === 'authentication_required') {
          // Found on the real Stripe sandbox: the bank step (3D Secure) cannot be done from a server
          // call. Stripe's own page for this invoice can do it, so the person is sent there.
          let approveUrl: string | null = null;
          try {
            approveUrl = str(loose(await stripe().invoices.retrieve(invoiceId)).hosted_invoice_url);
          } catch {
            // Without the link the person still gets a clear message and the "Update card" way out.
          }
          throw new GatewayCardError(cardError.message, cardError.declineCode, approveUrl);
        }
        if (cardError) throw cardError;
        throw error;
      }
    },

    async getInvoice(id) {
      try {
        return toInvoice(await stripe().invoices.retrieve(id));
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },

    async listInvoices(customerId, limit) {
      const page = await stripe().invoices.list({ customer: customerId, limit: Math.min(Math.max(1, limit), 100) });
      return page.data.map(toInvoice);
    },

    async getInvoicePdf(id) {
      const invoice = await stripe().invoices.retrieve(id);
      const url = str(loose(invoice).invoice_pdf);
      if (!url) throw new Error('Stripe has no PDF for this invoice yet.');
      return { kind: 'redirect', url };
    },

    verifyWebhook(rawBody, signatureHeader): GatewayEvent {
      if (!config.stripeWebhookSecret) throw new WebhookSignatureError('STRIPE_WEBHOOK_SECRET is not set');
      if (!signatureHeader) throw new WebhookSignatureError('Missing signature');
      let event: Stripe.Event;
      try {
        event = stripe().webhooks.constructEvent(rawBody, signatureHeader, config.stripeWebhookSecret);
      } catch {
        throw new WebhookSignatureError('Signature does not match');
      }
      const object = loose(loose(loose(event).data).object);
      const kind = str(object.object);
      const subscriptionDetails = loose(loose(object.parent).subscription_details);
      const reference = str(object.client_reference_id);
      const orgId =
        orgIdFrom(object.metadata) ??
        orgIdFrom(subscriptionDetails.metadata) ??
        (kind === 'checkout.session' && reference && UUID_RE.test(reference) ? reference : null);
      return {
        id: event.id,
        type: event.type,
        createdAt: fromUnix(loose(event).created) ?? now(),
        orgId,
        customerId: kind === 'customer' ? str(object.id) : idOf(object.customer),
        subscriptionId:
          kind === 'subscription' ? str(object.id) : (idOf(subscriptionDetails.subscription) ?? idOf(object.subscription)),
        invoiceId: kind === 'invoice' ? str(object.id) : null,
        checkoutSessionId: kind === 'checkout.session' ? str(object.id) : null,
        payload: event as unknown as Record<string, unknown>,
      };
    },

    async addUsageCharge({ customerId, subscriptionId, amountCents, description, idempotencyKey, orgId }) {
      const amount = Math.round(amountCents);
      if (!Number.isInteger(amount) || amount <= 0) throw new Error('A usage charge needs a positive amount.');
      if (idempotencyKey.trim() === '') throw new Error('A usage charge needs an idempotency key.');
      // A pending invoice item tied to the subscription: Stripe puts it on that subscription's next
      // invoice. `discountable: false` keeps a promo code off it. The idempotency key makes a rerun
      // within Stripe's 24 hours return this same item; the billing_usage_months row covers later.
      const item = await stripe().invoiceItems.create(
        {
          customer: customerId,
          subscription: subscriptionId,
          amount,
          currency: 'usd',
          description,
          discountable: false,
          metadata: { kitstak_usage: idempotencyKey, ...(orgId ? { kitstak_org_id: orgId } : {}) },
        },
        { idempotencyKey },
      );
      if (!item.id) throw new Error('Stripe returned an invoice item with no id.');
      return { id: item.id };
    },
  };

  return gateway;
}
