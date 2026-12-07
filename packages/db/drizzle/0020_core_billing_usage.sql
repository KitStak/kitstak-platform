/*
 * 0020_core_billing_usage: the WMS order allowance and its overage charge.
 *
 * The WMS includes 10,000 shipped orders a month per warehouse, pooled across the organization's
 * warehouses. Each started block of 10,000 more orders costs $500 on the next bill
 * (CATALOG.wmsOrders and wmsOverage in packages/billing/src/catalog.ts). Months are calendar months
 * in UTC.
 *
 * core.billing_usage_months: one row per organization, metric and month ('2026-11'). Written by the
 * billing jobs in packages/billing/src/jobs/wms-orders.ts:
 *
 *  - the 80% warning job counts the running month at most once an hour (quantity, counted_at) and
 *    stamps warned_at when it queued the email, so the email goes out once a month;
 *  - the overage job settles the month after it ends: charge_status goes from 'open' to 'not_due'
 *    (under the allowance) or to 'pending' and then 'charged' (an invoice item on the next bill).
 *
 * The row is the record that a month was charged. A month whose row says 'charged' is never charged
 * again, also after the gateway's own idempotency key has expired (Stripe keeps one for 24 hours).
 * A 'pending' row is a charge that was claimed and not yet confirmed: the next run sends it again
 * with the same key and the same amount, so it can never be charged twice.
 *
 * Safe to run again: every statement is IF NOT EXISTS or guarded. The foreign key to
 * core.organization is guarded on the target table, like 0009_core_billing_locks.sql.
 */
CREATE TABLE IF NOT EXISTS "core"."billing_usage_months" (
  "org_id"                  uuid NOT NULL,
  "metric"                  text NOT NULL,
  "month"                   text NOT NULL,
  "quantity"                integer NOT NULL DEFAULT 0,
  "counted_at"              timestamptz,
  "warned_at"               timestamptz,
  "warehouses"              integer,
  "included"                integer,
  "charge_status"           text NOT NULL DEFAULT 'open',
  "blocks"                  integer NOT NULL DEFAULT 0,
  "amount_cents"            integer NOT NULL DEFAULT 0,
  "description"             text,
  "gateway"                 text,
  "gateway_subscription_id" text,
  "gateway_item_id"         text,
  "idempotency_key"         text,
  "charged_at"              timestamptz,
  "error"                   text,
  "created_at"              timestamptz NOT NULL DEFAULT now(),
  "updated_at"              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "billing_usage_months_pkey" PRIMARY KEY ("org_id", "metric", "month"),
  CONSTRAINT "billing_usage_months_metric_check" CHECK ("metric" IN ('wms_orders')),
  CONSTRAINT "billing_usage_months_month_check" CHECK ("month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  CONSTRAINT "billing_usage_months_charge_status_check" CHECK ("charge_status" IN ('open', 'not_due', 'pending', 'charged')),
  CONSTRAINT "billing_usage_months_gateway_check" CHECK ("gateway" IS NULL OR "gateway" IN ('stripe', 'test')),
  CONSTRAINT "billing_usage_months_amounts_check" CHECK ("quantity" >= 0 AND "blocks" >= 0 AND "amount_cents" >= 0)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "billing_usage_months_unsettled_idx"
  ON "core"."billing_usage_months" ("metric", "month")
  WHERE "charge_status" IN ('open', 'pending');
--> statement-breakpoint
ALTER TABLE "core"."billing_usage_months" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$
BEGIN
  IF to_regclass('core.organization') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'billing_usage_months_org_id_organization_id_fk') THEN
    ALTER TABLE "core"."billing_usage_months" ADD CONSTRAINT "billing_usage_months_org_id_organization_id_fk"
      FOREIGN KEY ("org_id") REFERENCES "core"."organization"("id") ON DELETE CASCADE;
  END IF;
END $$;
