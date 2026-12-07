/**
 * core.billing_usage_months (drizzle/0020_core_billing_usage.sql): metered use per organization and
 * calendar month in UTC. Today the only metric is `wms_orders`, the WMS order allowance: the running
 * count, the 80% email stamp, and the month's overage charge once the month has ended.
 *
 * The SQL file is the source of truth (hand written, never `drizzle-kit push`). The foreign key to
 * core.organization exists in SQL only, guarded on the target table.
 */
import { sql } from 'drizzle-orm';
import { check, index, integer, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { coreSchema, createdAt, updatedAt } from '../_shared';
import { BILLING_GATEWAYS } from './billing';

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const BILLING_USAGE_METRICS = ['wms_orders'] as const;
export type BillingUsageMetric = (typeof BILLING_USAGE_METRICS)[number];

/**
 * 'open': the month is running, or has ended and is not settled yet. 'not_due': settled, nothing over
 * the allowance. 'pending': an overage charge was claimed and the gateway has not confirmed it yet.
 * 'charged': the gateway holds the charge for the next bill. Never charged again.
 */
export const BILLING_USAGE_CHARGE_STATUSES = ['open', 'not_due', 'pending', 'charged'] as const;
export type BillingUsageChargeStatus = (typeof BILLING_USAGE_CHARGE_STATUSES)[number];

export const billingUsageMonths = coreSchema.table(
  'billing_usage_months',
  {
    orgId: uuid('org_id').notNull(),
    metric: text('metric', { enum: BILLING_USAGE_METRICS }).notNull(),
    /** 'YYYY-MM', UTC. */
    month: text('month').notNull(),
    /** The last count: shipped orders for `wms_orders`. */
    quantity: integer('quantity').notNull().default(0),
    countedAt: timestamptz('counted_at'),
    /** When the 80% email was queued. Set once per month. */
    warnedAt: timestamptz('warned_at'),
    /** The plan's warehouses when the row was last written. */
    warehouses: integer('warehouses'),
    /** Orders the plan includes this month (10,000 per warehouse). */
    included: integer('included'),
    chargeStatus: text('charge_status', { enum: BILLING_USAGE_CHARGE_STATUSES }).notNull().default('open'),
    blocks: integer('blocks').notNull().default(0),
    amountCents: integer('amount_cents').notNull().default(0),
    /** The invoice line text, kept so a retry sends exactly the same charge. */
    description: text('description'),
    gateway: text('gateway', { enum: BILLING_GATEWAYS }),
    gatewaySubscriptionId: text('gateway_subscription_id'),
    /** The gateway's invoice item, once it confirmed the charge. */
    gatewayItemId: text('gateway_item_id'),
    idempotencyKey: text('idempotency_key'),
    chargedAt: timestamptz('charged_at'),
    error: text('error'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ name: 'billing_usage_months_pkey', columns: [t.orgId, t.metric, t.month] }),
    check('billing_usage_months_metric_check', sql`${t.metric} IN ('wms_orders')`),
    check('billing_usage_months_month_check', sql`${t.month} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check(
      'billing_usage_months_charge_status_check',
      sql`${t.chargeStatus} IN ('open', 'not_due', 'pending', 'charged')`,
    ),
    check('billing_usage_months_gateway_check', sql`${t.gateway} IS NULL OR ${t.gateway} IN ('stripe', 'test')`),
    check(
      'billing_usage_months_amounts_check',
      sql`${t.quantity} >= 0 AND ${t.blocks} >= 0 AND ${t.amountCents} >= 0`,
    ),
    index('billing_usage_months_unsettled_idx')
      .on(t.metric, t.month)
      .where(sql`${t.chargeStatus} IN ('open', 'pending')`),
  ],
);

export type BillingUsageMonth = typeof billingUsageMonths.$inferSelect;
