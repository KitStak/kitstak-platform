/**
 * The gateway seam (docs/billing/CONTRACTS.md section 10.1). Stripe and the built in test gateway
 * both implement `BillingGateway`, and everything above this file works with the normalized
 * `Gateway*` shapes only. No other file may know a gateway's own object shapes.
 */
import type { BillingInterval, PlanSelection, PriceKey, ProductId } from '../catalog';
import type { PaymentMethodSummary } from '../plan-state';

/**
 * Raise this number whenever `BillingGateway` gains or changes a method. A dev server keeps its
 * gateway object across hot reloads; the portal rebuilds it when this number moved, so new code never
 * calls a method an old object does not have.
 */
export const GATEWAY_CONTRACT_VERSION = 6;

export type GatewayKind = 'stripe' | 'test';
export type GatewaySubscriptionStatus = 'incomplete' | 'trialing' | 'active' | 'past_due' | 'unpaid' | 'canceled';

export interface BillingAddress {
  readonly line1?: string;
  readonly line2?: string;
  readonly city?: string;
  readonly state?: string;
  readonly postalCode?: string;
  /** ISO 2 letter country code. */
  readonly country?: string;
}

export interface GatewayItem {
  readonly id: string;
  readonly priceKey: PriceKey;
  readonly priceId: string;
  readonly product: ProductId;
  readonly quantity: number;
  /** Average per unit (amount / quantity, rounded). For display; a tiered price is not unit x quantity. */
  readonly unitCents: number;
  /** What this item charges per period. Sum these for the recurring total. */
  readonly amountCents: number;
}

/**
 * What the next bill will really charge (added in review round 1, CONTRACTS section 24). The
 * gateway works it out: Stripe from its invoice preview, the test gateway from the same math it
 * bills with. So the number on a screen is the number on the next invoice.
 */
export interface GatewayUpcoming {
  /** What the card will be charged, after a promo code and after credit. Never below 0. */
  readonly amountDueCents: number;
  /** A discount on the next bill (a promo code). 0 when there is none. */
  readonly discountCents: number;
  /** 'Promo code TEST10 (10% off)'. null when there is no discount. */
  readonly discountLabel: string | null;
  /** Credit that comes off the next bill. */
  readonly creditAppliedCents: number;
}

export interface GatewaySubscription {
  readonly id: string;
  readonly customerId: string;
  readonly orgId: string | null;
  readonly status: GatewaySubscriptionStatus;
  readonly interval: BillingInterval;
  readonly items: readonly GatewayItem[];
  readonly currentPeriodStart: Date;
  readonly currentPeriodEnd: Date;
  readonly trialEnd: Date | null;
  readonly cancelAtPeriodEnd: boolean;
  readonly cancelAt: Date | null;
  readonly canceledAt: Date | null;
  readonly endedAt: Date | null;
  /** Set while collection is paused. */
  readonly pauseResumesAt: Date | null;
  readonly paymentMethod: PaymentMethodSummary | null;
  readonly latestInvoiceId: string | null;
  /** Credit the customer holds (from plan changes). 0 or more. It comes off the next bills. */
  readonly creditBalanceCents: number;
  /** null when no bill is coming (canceled, set to end, paused) or the gateway could not say. */
  readonly upcoming: GatewayUpcoming | null;
}

export interface GatewayInvoiceLine {
  readonly description: string;
  readonly product: ProductId | null;
  readonly quantity: number;
  readonly unitCents: number;
  readonly amountCents: number;
  readonly proration: boolean;
}

export interface GatewayInvoice {
  readonly id: string;
  readonly customerId: string;
  readonly subscriptionId: string | null;
  readonly number: string | null;
  readonly status: 'draft' | 'open' | 'paid' | 'void' | 'uncollectible';
  readonly billingReason: string | null;
  readonly subtotalCents: number;
  readonly discountCents: number;
  readonly taxCents: number;
  readonly totalCents: number;
  readonly amountPaidCents: number;
  readonly amountDueCents: number;
  readonly lines: readonly GatewayInvoiceLine[];
  readonly periodStart: Date | null;
  readonly periodEnd: Date | null;
  readonly issuedAt: Date;
  readonly paidAt: Date | null;
  readonly attemptCount: number;
  readonly nextPaymentAttempt: Date | null;
  readonly lastErrorCode: string | null;
  readonly paymentMethodLast4: string | null;
  /** How much of this invoice was paid from the customer's credit. */
  readonly creditAppliedCents: number;
  /** How much of what was paid has been sent back. */
  readonly refundedCents: number;
}

export interface GatewayCheckoutSession {
  readonly id: string;
  readonly orgId: string | null;
  readonly status: 'open' | 'complete' | 'expired';
  readonly customerId: string | null;
  readonly subscriptionId: string | null;
  readonly url: string | null;
}

export interface GatewayEvent {
  readonly id: string;
  readonly type: string;
  readonly createdAt: Date;
  readonly orgId: string | null;
  readonly customerId: string | null;
  readonly subscriptionId: string | null;
  readonly invoiceId: string | null;
  readonly checkoutSessionId: string | null;
  /** Raw event, stored in core.billing_events.payload. */
  readonly payload: Record<string, unknown>;
}

export interface ChangePreview {
  /** Charged now, 0 when the change is a decrease. */
  readonly dueTodayCents: number;
  /** Credit that lands on the next bill, 0 on an increase. */
  readonly creditCents: number;
  /** Each period after the change, before tax. */
  readonly newRecurringCents: number;
  /** Signed. */
  readonly recurringDeltaCents: number;
  readonly nextChargeAt: Date;
  /**
   * The moment the amounts were worked out for. The server picks it (whole days, see
   * `prorationDateFor`); nothing from the browser is ever used as a date for money.
   */
  readonly prorationDate: Date;
  readonly lines: readonly GatewayInvoiceLine[];
  readonly taxCents: number;
  /** The price of the change for the days left, before credit. 0 when the change is a decrease. */
  readonly proratedCents: number;
  /** Credit the customer already had that pays for this change. `proratedCents` minus this is due today. */
  readonly creditAppliedCents: number;
}

export interface ProfileInput {
  readonly email: string;
  readonly name: string;
  readonly address: BillingAddress | null;
  readonly taxId: { type: string; value: string } | null;
}

export type GatewayInvoicePdf =
  | { kind: 'redirect'; url: string }
  | { kind: 'bytes'; bytes: Uint8Array; filename: string };

export interface BillingGateway {
  readonly kind: GatewayKind;
  ensureCustomer(input: {
    orgId: string;
    existingCustomerId: string | null;
    profile: ProfileInput;
  }): Promise<{ customerId: string }>;
  updateCustomer(customerId: string, profile: ProfileInput): Promise<void>;
  createCheckoutSession(input: {
    orgId: string;
    customerId: string;
    selection: PlanSelection;
    trialEnd: Date | null;
    successUrl: string;
    cancelUrl: string;
  }): Promise<{ id: string; url: string }>;
  getCheckoutSession(id: string): Promise<GatewayCheckoutSession | null>;
  /**
   * Closes every open checkout page of this customer, so only one can ever be paid. Returns how
   * many were closed. Called before a new session is made.
   */
  expireOpenCheckoutSessions(customerId: string): Promise<number>;
  /**
   * Ends a subscription right now and sends back what its latest invoice charged. Only used for a
   * second subscription that slipped in for an organization that already has a plan.
   */
  cancelAndRefund(subscriptionId: string): Promise<{ refundedCents: number }>;
  /**
   * Ends a subscription right now and drops its open bill, so that bill is never charged (review
   * round 3). For a customer who cancels while a payment is late: no more tries, nothing refunded,
   * nothing new invoiced. `voidedCents` is what the dropped bill still asked for, 0 when there was
   * no open bill. Safe to call again for a subscription that has already ended.
   */
  cancelNow(subscriptionId: string): Promise<{ subscription: GatewaySubscription; voidedCents: number }>;
  createPaymentUpdateSession(input: { customerId: string; returnUrl: string }): Promise<{ url: string }>;
  getSubscription(id: string): Promise<GatewaySubscription | null>;
  findSubscriptionForCustomer(customerId: string): Promise<GatewaySubscription | null>;
  previewChange(input: {
    subscriptionId: string;
    selection: PlanSelection;
    prorationDate: Date;
  }): Promise<ChangePreview>;
  applyChange(input: {
    subscriptionId: string;
    selection: PlanSelection;
    prorationDate: Date;
    /**
     * The amount the person confirmed (added on the real Stripe run, CONTRACTS section 24). A gateway
     * whose amount can move with the clock checks it once more right before it charges, and throws
     * `GatewayAmountChangedError` when it moved. A gateway that prices from `prorationDate` alone
     * may ignore it.
     */
    expectedDueTodayCents?: number;
  }): Promise<GatewaySubscription>;
  setCancelAtPeriodEnd(subscriptionId: string, cancel: boolean): Promise<GatewaySubscription>;
  pause(subscriptionId: string, resumesAt: Date): Promise<GatewaySubscription>;
  /**
   * Ends a pause. `billNow` (added during build, CONTRACTS section 24) is for a pause that already
   * began: the paid time is used up, so billing starts again today with a new period.
   */
  resume(subscriptionId: string, options?: { billNow?: boolean }): Promise<GatewaySubscription>;
  payLatestInvoice(subscriptionId: string): Promise<GatewayInvoice>;
  getInvoice(id: string): Promise<GatewayInvoice | null>;
  listInvoices(customerId: string, limit: number): Promise<readonly GatewayInvoice[]>;
  getInvoicePdf(id: string): Promise<GatewayInvoicePdf>;
  /** Throws WebhookSignatureError on a bad or missing signature. Never returns an unverified event. */
  verifyWebhook(rawBody: string, signatureHeader: string | null): GatewayEvent;
  /**
   * Adds a one off charge to the next bill of this subscription (the WMS orders over the monthly
   * allowance). Never charged at once and never discounted: no promo code or bundle price touches it.
   * The same `idempotencyKey` makes the charge once, however often it is sent. Returns the gateway's
   * id of the charge (a Stripe invoice item).
   */
  addUsageCharge(input: {
    customerId: string;
    subscriptionId: string;
    amountCents: number;
    description: string;
    idempotencyKey: string;
    orgId?: string;
  }): Promise<{ id: string }>;
}

export class WebhookSignatureError extends Error {
  /**
   * True for this error by name, also when it was made by another copy of this module. A dev hot
   * reload keeps the cached gateway, so its errors come from the older copy of the class.
   */
  static [Symbol.hasInstance](value: unknown): boolean {
    return typeof value === 'object' && value !== null && (value as { name?: unknown }).name === 'WebhookSignatureError';
  }
  constructor(message = 'Webhook signature check failed') {
    super(message);
    this.name = 'WebhookSignatureError';
  }
}

export class GatewayCardError extends Error {
  readonly declineCode: string | null;
  /**
   * Set when the bank wants the card holder to approve the payment (3D Secure): the gateway's own
   * page for the open invoice, where the bank step can be done. null in every other case.
   */
  readonly approveUrl: string | null;
  /** True for this error by name, also across copies of this module (see WebhookSignatureError). */
  static [Symbol.hasInstance](value: unknown): boolean {
    return typeof value === 'object' && value !== null && (value as { name?: unknown }).name === 'GatewayCardError';
  }
  constructor(message = 'The card was declined', declineCode: string | null = null, approveUrl: string | null = null) {
    super(message);
    this.name = 'GatewayCardError';
    this.declineCode = declineCode;
    this.approveUrl = approveUrl;
  }
}

/** The amount of a change moved between the preview a person confirmed and the charge. Nothing was charged. */
export class GatewayAmountChangedError extends Error {
  /** True for this error by name, also across copies of this module (see WebhookSignatureError). */
  static [Symbol.hasInstance](value: unknown): boolean {
    return typeof value === 'object' && value !== null && (value as { name?: unknown }).name === 'GatewayAmountChangedError';
  }
  constructor(message = 'The amount changed before the charge') {
    super(message);
    this.name = 'GatewayAmountChangedError';
  }
}
