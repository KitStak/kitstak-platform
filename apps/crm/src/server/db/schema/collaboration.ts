import {
  type AnyPgColumn,
  bigint,
  boolean,
  index,
  jsonb,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { crmSchema } from './_schema';
import { deletedAt, id, notificationKindEnum, orgId, ownedByUser, timestamps, userRef } from './_shared';
import { boards, items } from './boards';

/** Tiptap / ProseMirror JSON document (sanitized server-side before storage). */
export interface RichTextDoc {
  readonly type: 'doc';
  readonly content?: readonly unknown[];
}

/** Item updates (comments) with threaded replies. */
export const updates = crmSchema.table(
  'updates',
  {
    id: id(),
    orgId: orgId(),
    boardId: uuid('board_id')
      .notNull()
      .references(() => boards.id, { onDelete: 'cascade' }),
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'cascade' }),
    authorId: userRef('author_id'),
    parentUpdateId: uuid('parent_update_id').references((): AnyPgColumn => updates.id, {
      onDelete: 'cascade',
    }),
    body: jsonb('body').$type<RichTextDoc>().notNull(),
    /** Plain-text projection of `body` for search, previews and notifications. */
    bodyText: text('body_text').notNull().default(''),
    /** User ids mentioned in the body (denormalized for notification fan-out). */
    mentionedUserIds: uuid('mentioned_user_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    pinned: boolean('pinned').notNull().default(false),
    editedAt: timestamp('edited_at', { withTimezone: true, mode: 'date' }),
    ...timestamps(),
    deletedAt: deletedAt(),
  },
  (t) => [
    index('updates_item_created_idx').on(t.itemId, t.createdAt),
    index('updates_parent_idx').on(t.parentUpdateId),
    index('updates_board_created_idx').on(t.boardId, t.createdAt),
    index('updates_org_idx').on(t.orgId),
    /** Full-text search over update bodies (see services/search). */
    index('updates_search_idx').using('gin', sql`to_tsvector('simple'::regconfig, ${t.bodyText})`),
  ],
);

export const updateReactions = crmSchema.table(
  'update_reactions',
  {
    id: id(),
    orgId: orgId(),
    updateId: uuid('update_id')
      .notNull()
      .references(() => updates.id, { onDelete: 'cascade' }),
    userId: ownedByUser(),
    emoji: text('emoji').notNull(),
    ...timestamps(),
  },
  (t) => [uniqueIndex('update_reactions_uq').on(t.updateId, t.userId, t.emoji)],
);

/** "Seen by" receipts. */
export const updateReads = crmSchema.table(
  'update_reads',
  {
    id: id(),
    orgId: orgId(),
    updateId: uuid('update_id')
      .notNull()
      .references(() => updates.id, { onDelete: 'cascade' }),
    userId: ownedByUser(),
    readAt: timestamp('read_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('update_reads_uq').on(t.updateId, t.userId),
    index('update_reads_user_idx').on(t.userId),
  ],
);

export const files = crmSchema.table(
  'files',
  {
    id: id(),
    orgId: orgId(),
    boardId: uuid('board_id').references(() => boards.id, { onDelete: 'cascade' }),
    itemId: uuid('item_id').references(() => items.id, { onDelete: 'cascade' }),
    updateId: uuid('update_id').references(() => updates.id, { onDelete: 'cascade' }),
    /** Column key when attached through a files column. */
    columnKey: text('column_key'),
    uploadedBy: userRef('uploaded_by'),
    name: text('name').notNull(),
    mime: text('mime').notNull(),
    size: bigint('size', { mode: 'number' }).notNull(),
    /**
     * Opaque key in the object store, for a file uploaded before 0013. Null: the file is the row with
     * the same id in the documents service. Always one of the two (trigger `files_one_home`).
     */
    storageKey: text('storage_key').unique(),
    /** Hex SHA-256 of the content. */
    checksum: text('checksum'),
    ...timestamps(),
    deletedAt: deletedAt(),
  },
  (t) => [
    index('files_item_idx').on(t.itemId),
    index('files_update_idx').on(t.updateId),
    index('files_board_idx').on(t.boardId, t.createdAt),
    index('files_org_idx').on(t.orgId),
  ],
);

/** Activity log: every item/board change (powers the item "Activity" tab and undo). */
export const activityLog = crmSchema.table(
  'activity_log',
  {
    id: id(),
    orgId: orgId(),
    boardId: uuid('board_id').references(() => boards.id, { onDelete: 'cascade' }),
    itemId: uuid('item_id').references(() => items.id, { onDelete: 'cascade' }),
    /** Null when performed by the system / an automation. */
    actorId: userRef('actor_id'),
    automationId: uuid('automation_id'),
    /** e.g. item.created, item.updated, item.moved, item.deleted, column.created, group.renamed... */
    action: text('action').notNull(),
    columnKey: text('column_key'),
    before: jsonb('before').$type<unknown>(),
    after: jsonb('after').$type<unknown>(),
    ...timestamps(),
  },
  (t) => [
    index('activity_board_created_idx').on(t.boardId, t.createdAt),
    index('activity_item_created_idx').on(t.itemId, t.createdAt),
    index('activity_org_created_idx').on(t.orgId, t.createdAt),
  ],
);

/**
 * What a notification is about and how far its email got. What a person sees, its words and read
 * state, is the row with the same id in the shared service (`@kitstak/notifications`, CORE-17):
 * `payload` and `readAt` here are only kept for the release before drizzle/0014.
 */
export const notifications = crmSchema.table(
  'notifications',
  {
    id: id(),
    orgId: orgId(),
    userId: ownedByUser(),
    kind: notificationKindEnum('kind').notNull(),
    actorId: userRef('actor_id'),
    boardId: uuid('board_id').references(() => boards.id, { onDelete: 'cascade' }),
    itemId: uuid('item_id').references(() => items.id, { onDelete: 'cascade' }),
    updateId: uuid('update_id').references(() => updates.id, { onDelete: 'cascade' }),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    readAt: timestamp('read_at', { withTimezone: true, mode: 'date' }),
    /** The email scheduler is done with this row: sent, read first, or off in settings (drizzle/0008). */
    emailHandledAt: timestamp('email_handled_at', { withTimezone: true, mode: 'date' }),
    /** The email that carried this row went out. */
    emailedAt: timestamp('emailed_at', { withTimezone: true, mode: 'date' }),
    ...timestamps(),
  },
  (t) => [
    index('notifications_email_pending_idx')
      .on(t.userId, t.createdAt)
      .where(sql`${t.emailHandledAt} is null`),
    index('notifications_emailed_idx')
      .on(t.userId, t.emailedAt)
      .where(sql`${t.emailedAt} is not null`),
    index('notifications_user_created_idx').on(t.userId, t.createdAt),
    index('notifications_user_unread_idx')
      .on(t.userId)
      .where(sql`${t.readAt} is null`),
  ],
);
