import type { PricedLine } from '@kitstak/ledger-bridge';
import { bigint, jsonb, text, timestamp, unique, uuid, check } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { crmSchema } from './_schema';
import { organization } from './auth';
export const commercialQuotes = crmSchema
  .table(
    'commercial_quotes',
    {
      id: uuid('id').defaultRandom().primaryKey(),
      orgId: uuid('org_id')
        .notNull()
        .references(() => organization.id, { onDelete: 'cascade' }),
      dealId: uuid('deal_id').notNull(),
      customerId: uuid('customer_id').notNull(),
      /** The customer's name when the quote was approved (0012). */
      customerName: text('customer_name'),
      title: text('title').notNull(),
      totalCents: bigint('total_cents', { mode: 'bigint' }).notNull(),
      currency: text('currency').notNull(),
      estimateId: uuid('estimate_id'),
      /** The lines of the accepted estimate, copied at approval (0015). Null without an estimate. */
      lines: jsonb('lines').$type<PricedLine[]>(),
      approvedBy: uuid('approved_by').notNull(),
      approvedAt: timestamp('approved_at', { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      unique().on(t.orgId, t.dealId),
      unique().on(t.orgId, t.estimateId),
      check('commercial_quotes_total_cents_check', sql`${t.totalCents}>0`),
      check(
        'commercial_quotes_lines_check',
        sql`${t.lines} is null or (${t.estimateId} is not null and jsonb_typeof(${t.lines}) = 'array')`,
      ),
      check('commercial_quotes_currency_check', sql`${t.currency} ~ '^[A-Z]{3}$'`),
    ],
  )
  .enableRLS();
