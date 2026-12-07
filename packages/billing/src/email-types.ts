/**
 * The email contract (docs/billing/CONTRACTS.md section 13.1). PURE. Foundation queues these with
 * `enqueueEmail`; the lifecycle lane renders and sends them. All dates in payloads are ISO strings.
 */
import type { BillingInterval, Stack } from './catalog';

export type EmailTemplateId =
  | 'verify_email'
  | 'reset_password'
  | 'invitation'
  | 'welcome'
  | 'trial_ending'
  | 'trial_ended'
  | 'plan_started'
  | 'receipt'
  | 'payment_failed'
  | 'payment_action_required'
  | 'grace_ending'
  | 'cancel_scheduled'
  | 'paused'
  | 'plan_ended'
  | 'app_request'
  | 'wms_orders_warning';

export const EMAIL_TEMPLATE_IDS: readonly EmailTemplateId[] = [
  'verify_email',
  'reset_password',
  'invitation',
  'welcome',
  'trial_ending',
  'trial_ended',
  'plan_started',
  'receipt',
  'payment_failed',
  'payment_action_required',
  'grace_ending',
  'cancel_scheduled',
  'paused',
  'plan_ended',
  'app_request',
  'wms_orders_warning',
];

interface Base {
  readonly orgName: string;
  readonly portalUrl: string;
  /**
   * The organization the email is about. `enqueueEmail` writes it from the row's organization, so
   * senders leave it out. Every link in the email carries it (`org=<id>`), so a person who is in two
   * organizations lands in the right one (review round 4). Missing on older rows: links then open
   * the organization the person used last.
   */
  readonly orgId?: string;
}

export interface EmailPayloads {
  verify_email: {
    readonly code: string;
    readonly minutes: number;
    /** 'sign_in' when the code signs a person in ("Email me a code instead"). Missing: it verifies an address. */
    readonly purpose?: 'sign_in';
  };
  reset_password: { readonly code: string; readonly minutes: number };
  invitation: Base & { readonly inviterName: string; readonly acceptUrl: string; readonly expiresAt: string };
  /**
   * A member asked the people who manage billing to add an app (review round 5). `priceLine` is a
   * whole sentence from `quote()` ("It adds $28.80 per month."), or missing when there is no paid plan.
   */
  app_request: Base & { readonly askerName: string; readonly product: string; readonly priceLine?: string };
  welcome: Base & { readonly firstName: string; readonly products: Stack; readonly trialEndsAt: string };
  trial_ending: Base & {
    readonly daysLeft: 7 | 3 | 1;
    readonly trialEndsAt: string;
    readonly totalCents: number;
    readonly interval: BillingInterval;
    readonly products: Stack;
  };
  trial_ended: Base & { readonly trialEndedAt: string; readonly products: Stack };
  plan_started: Base & {
    readonly products: Stack;
    readonly totalCents: number;
    readonly interval: BillingInterval;
    readonly firstChargeAt: string;
    readonly dueTodayCents: number;
    /** What the first bill really charges when a trial is still running. Missing means `totalCents`. */
    readonly firstChargeCents?: number;
  };
  receipt: Base & {
    readonly invoiceId: string;
    readonly invoiceNumber: string | null;
    readonly amountPaidCents: number;
    readonly taxCents: number;
    readonly paidAt: string;
    readonly last4: string | null;
    readonly lines: readonly { description: string; amountCents: number }[];
    readonly nextChargeAt: string | null;
  };
  payment_failed: Base & {
    readonly amountDueCents: number;
    readonly last4: string | null;
    readonly nextRetryAt: string | null;
    /** The day full access ends (or ended): the first failed try plus the grace days. */
    readonly accessChangesAt: string;
    readonly attempt: number;
    /**
     * The moment this email was written (review round 3). A try that fails after `accessChangesAt`
     * must not say "update your card by" a day that has passed: the email then says the apps are
     * view only now. Missing on older rows; the template then uses the time it is rendered.
     */
    readonly asOf?: string;
  };
  payment_action_required: Base & { readonly amountDueCents: number; readonly last4: string | null };
  grace_ending: Base & {
    readonly amountDueCents: number;
    readonly accessChangesAt: string;
    /** The moment this email was written. See `payment_failed.asOf`. */
    readonly asOf?: string;
  };
  cancel_scheduled: Base & { readonly endsAt: string };
  paused: Base & { readonly startsAt: string; readonly resumesAt: string };
  plan_ended: Base & {
    readonly endedAt: string;
    /**
     * Why the plan ended (review round 3), so a customer who never canceled is told. 'canceled':
     * they canceled and the paid time ran out. 'canceled_unpaid': they canceled while a bill was
     * open; the plan ended that day and the bill was dropped. 'payment_failed': every try to
     * collect failed. Missing on older rows: the email then gives no reason.
     */
    readonly reason?: 'canceled' | 'canceled_unpaid' | 'payment_failed';
    /** The bill that was dropped or never collected. */
    readonly amountCents?: number | null;
    /** How many times the card was tried. */
    readonly attempts?: number | null;
  };
  /**
   * The WMS has shipped 80% or more of the orders the plan includes this month (UTC). Sent once a
   * month. `month` is 'YYYY-MM'. The block numbers come from `CATALOG.wmsOrders`, so the email says
   * what the catalog charges.
   */
  wms_orders_warning: Base & {
    readonly month: string;
    readonly orders: number;
    readonly includedOrders: number;
    readonly warehouses: number;
    readonly blockOrders: number;
    readonly blockCents: number;
    /** The moment the orders were counted. */
    readonly asOf: string;
  };
}
