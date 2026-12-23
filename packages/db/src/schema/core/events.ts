import { sql } from 'drizzle-orm';
import {
  check,
  bigint,
  foreignKey,
  index,
  integer,
  jsonb,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { coreSchema, createdAt } from '../_shared';
import { organization } from './auth';
export const eventOutbox = coreSchema
  .table(
    'event_outbox',
    {
      id: uuid('id').primaryKey(),
      orgId: uuid('org_id')
        .notNull()
        .references(() => organization.id, { onDelete: 'cascade' }),
      kind: text('kind').notNull(),
      source: text('source').notNull(),
      entityId: text('entity_id').notNull(),
      body: jsonb('body').notNull(),
      sequenceNo: bigint('sequence_no', { mode: 'bigint' }).generatedAlwaysAsIdentity(),
      createdAt: createdAt(),
    },
    (t) => [
      unique().on(t.orgId, t.id),
      index('event_order').on(t.orgId, t.source, t.entityId, t.sequenceNo),
      check('event_outbox_kind_check', sql`${t.kind} ~ '^[a-z_]+[.][a-z_]+[.]v[1-9][0-9]*$'`),
    ],
  )
  .enableRLS();
export const eventDeliveries = coreSchema
  .table(
    'event_deliveries',
    {
      orgId: uuid('org_id').notNull(),
      eventId: uuid('event_id').notNull(),
      consumer: text('consumer').notNull(),
      attempts: integer('attempts').notNull().default(0),
      availableAt: timestamp('available_at', { withTimezone: true }).notNull().defaultNow(),
      processedAt: timestamp('processed_at', { withTimezone: true }),
      parkedAt: timestamp('parked_at', { withTimezone: true }),
      reason: text('reason'),
    },
    (t) => [
      primaryKey({ columns: [t.eventId, t.consumer] }),
      foreignKey({
        columns: [t.orgId, t.eventId],
        foreignColumns: [eventOutbox.orgId, eventOutbox.id],
      }).onDelete('cascade'),
      check('event_deliveries_attempts_check', sql`${t.attempts}>=0`),
      check('event_deliveries_check', sql`${t.processedAt} is null or ${t.parkedAt} is null`),
      index('event_deliveries_ready')
        .on(t.orgId, t.consumer, t.availableAt)
        .where(sql`${t.processedAt} is null and ${t.parkedAt} is null`),
    ],
  )
  .enableRLS();
export const eventRecoveries = coreSchema
  .table('event_recoveries', {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    eventId: uuid('event_id').notNull(),
    /** Who retried or dismissed. Null when the 30 day limit closed it. */
    actorId: uuid('actor_id'),
    consumer: text('consumer').notNull().default('ledger'),
    attempts: integer('attempts').notNull(),
    reason: text('reason'),
    recoveredAt: timestamp('recovered_at', { withTimezone: true }).notNull().defaultNow(),
  })
  .enableRLS();
