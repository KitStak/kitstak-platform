/**
 * crm.customer_links / crm.core_item_links (renamed from item_links: the CRM app owns its own crm.item_links board table) — cross-app link bridges (BLUEPRINT.md §2.3).
 * Keep each app's native model intact; board/item ids are plain uuids into the CRM's
 * own crm.* tables (no FK — those tables live in apps/crm's schema).
 */
import { foreignKey, unique, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { crmSchema } from '../_shared';
import { customers } from './customers';
import { items } from './items';

/** CRM account board item <-> core customer. */
export const customerLinks = crmSchema.table(
  'customer_links',
  {
    coreCustomerId: uuid('core_customer_id').notNull(),
    orgId: uuid('org_id').notNull(),
    /** crm.boards.id (kind='accounts'). */
    boardId: uuid('board_id').notNull(),
    /** crm.items.id (board row, NOT core.items). */
    itemId: uuid('item_id').notNull(),
  },
  (t) => [
    unique('customer_links_one_account').on(t.orgId, t.itemId),
    foreignKey({
      name: 'customer_links_customer_org_fk',
      columns: [t.orgId, t.coreCustomerId],
      foreignColumns: [customers.orgId, customers.id],
    }).onDelete('cascade'),
    primaryKey({ name: 'customer_links_pkey', columns: [t.coreCustomerId, t.itemId] }),
  ],
);

/** CRM board item <-> core item (deal line / catalog ref). */
export const itemLinks = crmSchema.table(
  'core_item_links',
  {
    orgId: uuid('org_id').notNull(),
    coreItemId: uuid('core_item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'cascade' }),
    /** crm.items.id (board row). */
    itemId: uuid('item_id').notNull(),
    columnKey: text('column_key'),
  },
  (t) => [
    primaryKey({ name: 'core_item_links_pkey', columns: [t.coreItemId, t.itemId] }),
    foreignKey({
      name: 'bridge_core_org_fk',
      columns: [t.orgId, t.coreItemId],
      foreignColumns: [items.orgId, items.id],
    }).onDelete('cascade'),
    // The second composite FK targets the CRM-owned table in deploy/tenant-guards/item-links.sql.
  ],
);

export type CustomerLink = typeof customerLinks.$inferSelect;
export type ItemLink = typeof itemLinks.$inferSelect;
