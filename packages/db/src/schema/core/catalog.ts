import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  integer,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { coreSchema } from '../_shared';
import { organization } from './auth';

export const catalogEntries = coreSchema
  .table(
    'catalog_entries',
    {
      id: uuid('id').primaryKey().defaultRandom(),
      orgId: uuid('org_id')
        .notNull()
        .references(() => organization.id, { onDelete: 'cascade' }),
      kind: text('kind').notNull(),
      code: text('code').notNull(),
      name: text('name').notNull(),
      version: integer('version').notNull().default(1),
      archived: boolean('archived').notNull().default(false),
    },
    (t) => [
      unique().on(t.orgId, t.kind, t.code),
      unique().on(t.orgId, t.id),
      check('catalog_entries_kind_check', sql`${t.kind} in ('service','department','document')`),
      check('catalog_entries_code_check', sql`${t.code} ~ '^[A-Z0-9][A-Z0-9_.-]{0,63}$'`),
      check(
        'catalog_entries_name_check',
        sql`${t.name}=btrim(${t.name}) and length(${t.name}) between 1 and 160`,
      ),
      check('catalog_entries_version_check', sql`${t.version}>0`),
    ],
  )
  .enableRLS();
export const catalogHistory = coreSchema
  .table(
    'catalog_history',
    {
      orgId: uuid('org_id').notNull(),
      entryId: uuid('entry_id').notNull(),
      version: integer('version').notNull(),
      actorId: uuid('actor_id').notNull(),
      name: text('name').notNull(),
      archived: boolean('archived').notNull(),
      changedAt: timestamp('changed_at', { withTimezone: true }).notNull().defaultNow(),
    },
    (t) => [
      primaryKey({ columns: [t.orgId, t.entryId, t.version] }),
      foreignKey({
        columns: [t.orgId, t.entryId],
        foreignColumns: [catalogEntries.orgId, catalogEntries.id],
      }).onDelete('cascade'),
    ],
  )
  .enableRLS();
export const catalogBindings = coreSchema
  .table(
    'catalog_bindings',
    {
      orgId: uuid('org_id').notNull(),
      kind: text('kind').notNull(),
      nativeId: uuid('native_id').notNull(),
      code: text('code').notNull(),
      actorId: uuid('actor_id').notNull(),
      linkedAt: timestamp('linked_at', { withTimezone: true }).defaultNow().notNull(),
    },
    (t) => [
      primaryKey({ columns: [t.orgId, t.kind, t.nativeId] }),
      foreignKey({
        columns: [t.orgId, t.kind, t.code],
        foreignColumns: [catalogEntries.orgId, catalogEntries.kind, catalogEntries.code],
      }).onDelete('cascade'),
    ],
  )
  .enableRLS();
