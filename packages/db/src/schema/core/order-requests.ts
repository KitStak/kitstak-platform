import { sql } from 'drizzle-orm';
import { check, text, uuid, unique, timestamp } from 'drizzle-orm/pg-core';
import { coreSchema } from '../_shared';
import { organization } from './auth';
export const orderRequests = coreSchema
  .table(
    'order_requests',
    {
      id: uuid('id').defaultRandom().primaryKey(),
      orgId: uuid('org_id')
        .notNull()
        .references(() => organization.id, { onDelete: 'cascade' }),
      source: text('source').notNull(),
      sourceVersion: text('source_version'),
      sourceId: uuid('source_id').notNull(),
      containerId: uuid('container_id'),
      customerId: uuid('customer_id').notNull(),
      requestedBy: uuid('requested_by').notNull(),
      expiresAt: timestamp('expires_at', { withTimezone: true })
        .notNull()
        .default(sql`now()+interval '30 minutes'`),
      targetId: uuid('target_id'),
      completedAt: timestamp('completed_at', { withTimezone: true }),
    },
    (t) => [
      unique().on(t.orgId, t.source, t.sourceId),
      check('order_requests_source_check', sql`${t.source} in ('deal','build')`),
      check('order_requests_check', sql`(${t.targetId} is null)=(${t.completedAt} is null)`),
    ],
  )
  .enableRLS();
