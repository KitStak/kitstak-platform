/** Append-only Core history. The checks and triggers live in 0059_core_audit.sql. */
import { sql } from 'drizzle-orm';
import { index, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { coreSchema } from '../_shared';

export const auditEvents = coreSchema.table(
  'audit_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    occurredAt: timestamp('occurred_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    orgId: uuid('org_id').notNull(),
    actorId: uuid('actor_id'),
    source: text('source').notNull(),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: uuid('entity_id').notNull(),
    changes: text('changes')
      .array()
      .notNull()
      .default(sql`'{}'`),
  },
  (t) => [
    index('audit_org_time').on(t.orgId, t.occurredAt.desc(), t.id.desc()),
    index('audit_source_time').on(t.orgId, t.source, t.occurredAt.desc(), t.id.desc()),
  ],
);
