/**
 * The shared in app notification service (CORE-17), on `core.notification_items`
 * (packages/db/drizzle/0066_notifications.sql).
 *
 * A notification is `{ app, kind, params }` for one reader in one organization. This package
 * stores and reads rows; the app that owns a kind turns it into words at read time, for the
 * reader, so nobody receives a number they may not see.
 *
 * Tenancy: every statement here names the organization and the app, and every read or change of
 * a reader's list also names the reader. The caller passes its own database handle (the bridge
 * rule), so a guarded app runs these statements under its own role and row level security.
 */
import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';

/** The apps that own notification kinds: the licensable apps (`MODULES` in `@kitstak/entitlements`). */
export const NOTIFICATION_APPS = ['crm', 'wms', 'projects', 'pulse', 'crew', 'ledger'] as const;
export type NotificationApp = (typeof NOTIFICATION_APPS)[number];

/** Any drizzle database or transaction handle. */
export interface NotificationExecutor {
  execute(query: SQL): PromiseLike<unknown>;
}

/** Whose rows a write touches: one app in one organization. */
export interface NotificationOwner {
  readonly orgId: string;
  readonly app: NotificationApp;
}

/** Whose list a read or change touches: one reader's notifications from one app in one organization. */
export interface NotificationReader extends NotificationOwner {
  readonly userId: string;
}

export interface NotificationInput {
  /** The row's id, for an app that keeps a record of its own under the same id. Default: a new one. */
  readonly id?: string;
  readonly userId: string;
  readonly kind: string;
  readonly params?: Record<string, unknown>;
  /** A path inside the app: one leading slash, never a host. */
  readonly url?: string | null;
  /**
   * What the notification is about, such as one request or one week. A newer notification about
   * the same thing takes the place of the older one for that reader.
   */
  readonly subject?: string | null;
  readonly actorId?: string | null;
}

export interface NotificationItem {
  readonly id: string;
  readonly kind: string;
  readonly params: Record<string, unknown>;
  readonly url: string | null;
  readonly subject: string | null;
  readonly actorId: string | null;
  readonly readAt: Date | null;
  readonly archivedAt: Date | null;
  readonly createdAt: Date;
}

export interface ListOptions {
  /** Default 20, at most 200. */
  readonly limit?: number;
  readonly unreadOnly?: boolean;
  /** Only these kinds. An empty list finds nothing. */
  readonly kinds?: readonly string[];
  readonly within?: NotificationsWithin;
  /** The ones put away instead of the listed ones. */
  readonly archived?: boolean;
  /** Only what comes after this one in the list: the last notification of the page before. */
  readonly before?: PageEnd;
}

/**
 * The last notification of a page. Its own time is read from its row, because a `Date` has no
 * microseconds; `createdAt` counts only when that row is gone.
 */
export interface PageEnd {
  readonly id: string;
  readonly createdAt: Date;
}

/**
 * A subquery of notification ids over the app's own tables, for an app that shows a reader only what
 * they may still open. It only ever narrows: the organization, the app and the reader still apply.
 */
export type NotificationsWithin = SQLWrapper;

export interface KindCount {
  readonly kind: string;
  /** Listed, not put away. */
  readonly listed: number;
  /** Listed and not read. */
  readonly unread: number;
  readonly archived: number;
}

/** A caller passed something this service never stores. Always a bug in the caller, never user input to echo. */
export class NotificationInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotificationInputError';
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BATCH = 500;
const MAX_IDS = 1000;
/** `\u0000` in JSON text that is an escape, not the six characters after an escaped backslash. */
const NUL_ESCAPE = /(?<!\\)(?:\\\\)*\\u0000/;

export const isNotificationApp = (value: unknown): value is NotificationApp =>
  typeof value === 'string' && (NOTIFICATION_APPS as readonly string[]).includes(value);

/** True for a path that stays inside the app: `/x`, never `//host`, `/\host`, a scheme or a control character. */
export function isInternalPath(value: string): boolean {
  if (value.length === 0 || value.length > 2000) return false;
  if (value[0] !== '/' || value[1] === '/' || value[1] === '\\') return false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

function uuid(value: unknown, name: string): string {
  if (typeof value !== 'string' || !UUID_RE.test(value))
    throw new NotificationInputError(`${name} must be a uuid`);
  return value.toLowerCase();
}

function owner(scope: NotificationOwner): NotificationOwner {
  if (!isNotificationApp(scope.app)) throw new NotificationInputError('app is not a known app');
  return { orgId: uuid(scope.orgId, 'orgId'), app: scope.app };
}

function reader(scope: NotificationReader): NotificationReader {
  return { ...owner(scope), userId: uuid(scope.userId, 'userId') };
}

function rows(result: unknown): Record<string, unknown>[] {
  if (Array.isArray(result)) return result as Record<string, unknown>[];
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray(result.rows))
    return result.rows as Record<string, unknown>[];
  throw new Error('Unsupported notification query result');
}

const date = (value: unknown): Date => (value instanceof Date ? value : new Date(String(value)));
const dateOrNull = (value: unknown): Date | null =>
  value === null || value === undefined ? null : date(value);

/** Only real uuids reach a statement; anything else is dropped, so a bad id matches nothing. */
function idList(ids: readonly string[]): string[] {
  const list = [...new Set(ids.filter((id) => typeof id === 'string' && UUID_RE.test(id)))];
  if (list.length > MAX_IDS) throw new NotificationInputError(`at most ${MAX_IDS} ids in one call`);
  return list;
}

/**
 * Half an emoji, which cutting a text to a length can leave, becomes the replacement character, as it
 * does in a text column. Postgres refuses it in jsonb, and that would undo the caller's change.
 */
const wellFormed = (_key: string, value: unknown): unknown =>
  typeof value === 'string' ? value.toWellFormed() : value;

const uuidArray = (ids: readonly string[]): SQL => sql`${JSON.stringify(ids)}::jsonb`;
const only = (within: NotificationsWithin | undefined): SQL => (within ? sql`and id in ${within}` : sql``);
const inIds = (ids: readonly string[]): SQL =>
  sql`id in (select value::uuid from jsonb_array_elements_text(${uuidArray(ids)}))`;

/**
 * Adds notifications for an app's readers in one organization. Call it with the transaction of the
 * change it reports. An older, still listed notification with the same reader and subject is put
 * away first; of several inputs with the same reader and subject, the last one is added. Inside a
 * transaction, concurrent calls about the same subject take turns. A call may carry any number of
 * inputs; they are written 500 to a statement. Returns how many were added.
 *
 * The caller decides who is told: this service does not check that a reader belongs to the
 * organization, and a row is only ever read back through that reader's own session there.
 */
export async function addNotifications(
  tx: NotificationExecutor,
  scope: NotificationOwner,
  inputs: readonly NotificationInput[],
): Promise<number> {
  const { orgId, app } = owner(scope);
  if (inputs.length === 0) return 0;
  const values = inputs.map((input) => {
    const kind = typeof input.kind === 'string' ? input.kind : '';
    if (kind.length < 1 || kind.length > 120)
      throw new NotificationInputError('kind must be 1 to 120 characters');
    const params = input.params ?? {};
    if (typeof params !== 'object' || params === null || Array.isArray(params))
      throw new NotificationInputError('params must be an object');
    const url = input.url ?? null;
    if (url !== null && !isInternalPath(url))
      throw new NotificationInputError('url must be a path inside the app');
    const subject = input.subject ?? null;
    if (subject !== null && (subject.length < 1 || subject.length > 300))
      throw new NotificationInputError('subject must be 1 to 300 characters');
    return {
      id: input.id === undefined ? null : uuid(input.id, 'id'),
      user_id: uuid(input.userId, 'userId'),
      kind,
      params,
      url,
      subject,
      actor_id: input.actorId ? uuid(input.actorId, 'actorId') : null,
    };
  });
  // The last input about a subject wins inside one call too, as it does across calls.
  const seen = new Set<string>();
  const kept = values
    .reverse()
    .filter((value) => {
      if (value.subject === null) return true;
      const key = `${value.user_id}\n${value.subject}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .reverse();
  // Postgres refuses a NUL character in text and jsonb; say so here, not as a database error.
  // Every input is checked before the first statement, so a bad one adds nothing.
  const bodies: string[] = [];
  for (let at = 0; at < kept.length; at += MAX_BATCH) {
    const body = JSON.stringify(kept.slice(at, at + MAX_BATCH), wellFormed);
    if (NUL_ESCAPE.test(body)) throw new NotificationInputError('a NUL character cannot be stored');
    bodies.push(body);
  }
  const subjects = [...seen].sort();
  if (subjects.length > 0) {
    // Two transactions adding the same subject for the same reader take turns, so the later one
    // sees and puts away the earlier one. The locks are held to the end of the caller's transaction.
    await tx.execute(sql`
      select pg_advisory_xact_lock(hashtextextended(${`notification:${orgId}:${app}:`} || key, 0))
        from (select value as key from jsonb_array_elements_text(${JSON.stringify(subjects, wellFormed)}::jsonb) order by 1) keys`);
  }
  // A large call goes in statements of at most 500 rows. No reader and subject pair is in
  // two of them, so each statement puts away only rows from before this call.
  let added = 0;
  for (const body of bodies) {
    const made = await tx.execute(sql`
    with input as (
      select * from jsonb_to_recordset(${body}::jsonb)
        as x(id uuid, user_id uuid, kind text, params jsonb, url text, subject text, actor_id uuid)
    ), put_away as (
      update core.notification_items n set archived_at = now(), updated_at = now()
        from (select distinct user_id, subject from input where subject is not null) s
       where n.org_id = ${orgId}::uuid and n.app = ${app} and n.user_id = s.user_id
         and n.subject = s.subject and n.archived_at is null
    )
    insert into core.notification_items(id, org_id, user_id, app, kind, params, url, subject, actor_id)
    select coalesce(id, gen_random_uuid()), ${orgId}::uuid, user_id, ${app}, kind, params, url, subject, actor_id from input
    returning id`);
    added += rows(made).length;
  }
  return added;
}

/** The reader's listed notifications from one app, newest first, or with `archived` the ones put away. */
export async function listNotifications(
  db: NotificationExecutor,
  scope: NotificationReader,
  options: ListOptions = {},
): Promise<NotificationItem[]> {
  const { orgId, app, userId } = reader(scope);
  const limit = Math.max(1, Math.min(Math.trunc(options.limit ?? 20) || 20, 200));
  if (options.kinds && options.kinds.length === 0) return [];
  const end = options.before;
  const older = end
    ? sql`and (created_at, id) < (
        coalesce((select last.created_at from core.notification_items last
                   where last.id = ${uuid(end.id, 'before.id')}::uuid and last.org_id = ${orgId}::uuid
                     and last.user_id = ${userId}::uuid and last.app = ${app}),
                 ${end.createdAt.toISOString()}::timestamptz), ${end.id}::uuid)`
    : sql``;
  const kinds = options.kinds
    ? sql`and kind in (select jsonb_array_elements_text(${JSON.stringify(options.kinds)}::jsonb))`
    : sql``;
  const found = await db.execute(sql`
    select id, kind, params, url, subject, actor_id, read_at, archived_at, created_at
      from core.notification_items
     where org_id = ${orgId}::uuid and user_id = ${userId}::uuid and app = ${app}
       and ${options.archived ? sql`archived_at is not null` : sql`archived_at is null`}
       ${options.unreadOnly ? sql`and read_at is null` : sql``} ${kinds} ${only(options.within)} ${older}
     order by created_at desc, id desc
     limit ${limit}`);
  return rows(found).map((row) => ({
    id: String(row.id),
    kind: String(row.kind),
    params: (row.params ?? {}) as Record<string, unknown>,
    url: row.url === null ? null : String(row.url),
    subject: row.subject === null ? null : String(row.subject),
    actorId: row.actor_id === null ? null : String(row.actor_id),
    readAt: dateOrNull(row.read_at),
    archivedAt: dateOrNull(row.archived_at),
    createdAt: date(row.created_at),
  }));
}

/** How many of the reader's listed notifications from one app are unread. */
export async function countUnreadNotifications(
  db: NotificationExecutor,
  scope: NotificationReader,
  options: { readonly within?: NotificationsWithin } = {},
): Promise<number> {
  const { orgId, app, userId } = reader(scope);
  const [row] = rows(
    await db.execute(sql`
      select count(*)::int as n from core.notification_items
       where org_id = ${orgId}::uuid and user_id = ${userId}::uuid and app = ${app}
         and read_at is null and archived_at is null ${only(options.within)}`),
  );
  return Number(row?.n ?? 0);
}

/** How many notifications of each kind the reader has from one app. A kind with none is left out. */
export async function countNotificationsByKind(
  db: NotificationExecutor,
  scope: NotificationReader,
  options: { readonly within?: NotificationsWithin } = {},
): Promise<KindCount[]> {
  const { orgId, app, userId } = reader(scope);
  const found = await db.execute(sql`
    select kind, count(*) filter (where archived_at is null)::int as listed,
           count(*) filter (where archived_at is null and read_at is null)::int as unread,
           count(*) filter (where archived_at is not null)::int as archived
      from core.notification_items
     where org_id = ${orgId}::uuid and user_id = ${userId}::uuid and app = ${app} ${only(options.within)}
     group by kind order by kind`);
  return rows(found).map((row) => ({
    kind: String(row.kind),
    listed: Number(row.listed),
    unread: Number(row.unread),
    archived: Number(row.archived),
  }));
}

/** Which of the reader's own notifications among `ids` they have read or put away. */
export async function settledNotifications(
  db: NotificationExecutor,
  scope: NotificationReader,
  ids: readonly string[],
): Promise<Set<string>> {
  const { orgId, app, userId } = reader(scope);
  const list = idList(ids);
  if (list.length === 0) return new Set();
  const found = await db.execute(sql`
    select id from core.notification_items
     where org_id = ${orgId}::uuid and user_id = ${userId}::uuid and app = ${app}
       and (read_at is not null or archived_at is not null) and ${inIds(list)}`);
  return new Set(rows(found).map((row) => String(row.id)));
}

/** Whether the reader ever read one of an app's notifications in this organization. */
export async function hasReadNotifications(
  db: NotificationExecutor,
  scope: NotificationReader,
): Promise<boolean> {
  const { orgId, app, userId } = reader(scope);
  const found = await db.execute(sql`
    select id from core.notification_items
     where org_id = ${orgId}::uuid and user_id = ${userId}::uuid and app = ${app} and read_at is not null
     limit 1`);
  return rows(found).length > 0;
}

/**
 * Marks the reader's own notifications read or unread, the ids given or all of them, and returns the
 * ids that changed: exactly what an Undo has to bring back.
 */
export async function changeNotificationsRead(
  db: NotificationExecutor,
  scope: NotificationReader,
  read: boolean,
  options: {
    readonly ids?: readonly string[];
    readonly within?: NotificationsWithin;
    readonly listedOnly?: boolean;
  } = {},
): Promise<string[]> {
  const { orgId, app, userId } = reader(scope);
  const list = options.ids ? idList(options.ids) : null;
  if (list && list.length === 0) return [];
  const changed = await db.execute(sql`
    update core.notification_items set read_at = ${read ? sql`now()` : sql`null`}, updated_at = now()
     where org_id = ${orgId}::uuid and user_id = ${userId}::uuid and app = ${app}
       and ${read ? sql`read_at is null` : sql`read_at is not null`} ${list ? sql`and ${inIds(list)}` : sql``}
       ${options.listedOnly ? sql`and archived_at is null` : sql``} ${only(options.within)}
    returning id`);
  return rows(changed).map((row) => String(row.id));
}

/** Marks the reader's own notifications read: the ids given, or all of them. Returns how many changed. */
export async function markNotificationsRead(
  db: NotificationExecutor,
  scope: NotificationReader,
  ids?: readonly string[],
  options: { readonly within?: NotificationsWithin; readonly listedOnly?: boolean } = {},
): Promise<number> {
  return (await changeNotificationsRead(db, scope, true, { ...options, ids })).length;
}

/** Marks the reader's own notifications unread again. Returns how many changed. */
export async function markNotificationsUnread(
  db: NotificationExecutor,
  scope: NotificationReader,
  ids: readonly string[],
  options: { readonly within?: NotificationsWithin } = {},
): Promise<number> {
  return (await changeNotificationsRead(db, scope, false, { ...options, ids })).length;
}

/**
 * Puts the reader's own notifications away (kept for the record, not listed) and marks them read.
 * With `keepUnread` the read state stays, for an app that can bring them back.
 */
export async function archiveNotifications(
  db: NotificationExecutor,
  scope: NotificationReader,
  ids: readonly string[],
  options: { readonly within?: NotificationsWithin; readonly keepUnread?: boolean } = {},
): Promise<number> {
  const { orgId, app, userId } = reader(scope);
  const list = idList(ids);
  if (list.length === 0) return 0;
  const changed = await db.execute(sql`
    update core.notification_items
       set archived_at = now(), read_at = ${options.keepUnread ? sql`read_at` : sql`coalesce(read_at, now())`},
           updated_at = now()
     where org_id = ${orgId}::uuid and user_id = ${userId}::uuid and app = ${app}
       and archived_at is null and ${inIds(list)} ${only(options.within)}
    returning id`);
  return rows(changed).length;
}

/** Lists the reader's own notifications again after they were put away. Returns how many changed. */
export async function restoreNotifications(
  db: NotificationExecutor,
  scope: NotificationReader,
  ids: readonly string[],
  options: { readonly within?: NotificationsWithin } = {},
): Promise<number> {
  const { orgId, app, userId } = reader(scope);
  const list = idList(ids);
  if (list.length === 0) return 0;
  const changed = await db.execute(sql`
    update core.notification_items set archived_at = null, updated_at = now()
     where org_id = ${orgId}::uuid and user_id = ${userId}::uuid and app = ${app}
       and archived_at is not null and ${inIds(list)} ${only(options.within)}
    returning id`);
  return rows(changed).length;
}

/**
 * Puts away the reader's older copies of a listed notification with the very same kind, params,
 * link and subject, so a list never shows the same words twice. Returns how many were put away.
 */
export async function archiveRepeatedNotifications(
  db: NotificationExecutor,
  scope: NotificationReader,
): Promise<number> {
  const { orgId, app, userId } = reader(scope);
  const changed = await db.execute(sql`
    update core.notification_items n set archived_at = now(), updated_at = now()
     where n.org_id = ${orgId}::uuid and n.user_id = ${userId}::uuid and n.app = ${app}
       and n.archived_at is null
       and exists (
         select 1 from core.notification_items m
          where m.org_id = n.org_id and m.user_id = n.user_id and m.app = n.app
            and m.archived_at is null and m.kind = n.kind and m.params = n.params
            and coalesce(m.url, '') = coalesce(n.url, '') and m.subject is not distinct from n.subject
            and (m.created_at, m.id) > (n.created_at, n.id)
       )
    returning n.id`);
  return rows(changed).length;
}

/**
 * Deletes an app's notifications in one organization that were read before `readBefore`: the
 * retention sweep an app runs from its own cron (90 days in Pulse and Ledger). Unread ones stay.
 * Returns how many were deleted.
 */
export async function purgeReadNotifications(
  db: NotificationExecutor,
  scope: NotificationOwner,
  readBefore: Date,
): Promise<number> {
  const { orgId, app } = owner(scope);
  if (!(readBefore instanceof Date) || Number.isNaN(readBefore.getTime()))
    throw new NotificationInputError('readBefore must be a date');
  const gone = await db.execute(sql`
    delete from core.notification_items
     where org_id = ${orgId}::uuid and app = ${app} and read_at < ${readBefore.toISOString()}::timestamptz
    returning id`);
  return rows(gone).length;
}

/**
 * Deletes every notification of one app in one organization, read or not: for an app that removes
 * all of its data for an organization. Another app's notifications stay. Returns how many were deleted.
 * Call it only where a person asked for that data to be deleted. Never call it when an entitlement
 * ends: an app an organization no longer pays for stays view only and keeps its data (ADR-022).
 */
export async function removeAppNotifications(
  db: NotificationExecutor,
  scope: NotificationOwner,
): Promise<number> {
  const { orgId, app } = owner(scope);
  const gone = await db.execute(sql`
    delete from core.notification_items where org_id = ${orgId}::uuid and app = ${app} returning id`);
  return rows(gone).length;
}

/**
 * Removes an app's notifications in one organization whose params name one of `ids` under `key`,
 * for every reader. For the app's own cleanup when the records a notification is about are
 * deleted. Returns how many were removed.
 */
export async function removeLinkedNotifications(
  db: NotificationExecutor,
  scope: NotificationOwner,
  key: string,
  ids: readonly string[],
): Promise<number> {
  const { orgId, app } = owner(scope);
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,59}$/.test(key))
    throw new NotificationInputError('key must be a plain name');
  let removed = 0;
  const all = [...new Set(ids.filter((id) => typeof id === 'string' && UUID_RE.test(id)))];
  for (let at = 0; at < all.length; at += MAX_IDS) {
    const gone = await db.execute(sql`
      delete from core.notification_items
       where org_id = ${orgId}::uuid and app = ${app}
         and params->>${key} in (select jsonb_array_elements_text(${uuidArray(all.slice(at, at + MAX_IDS))}))
      returning id`);
    removed += rows(gone).length;
  }
  return removed;
}
