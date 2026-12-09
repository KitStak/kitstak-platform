/**
 * What a person opens from the home page search (core.search_pick, migration 0018). It is private
 * to the person: every statement names the person from the session, and nothing here reads another
 * person's rows. The search uses it to rank their usual records first and to list "Recent".
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import type { Module } from '@kitstak/entitlements';
import type { PickStat, RememberedRow } from '@/lib/search/affinity';
import type { PickedLink } from '@/lib/search/report';
import type { SearchApp, SearchKind } from '@/lib/search/types';
import type { Database } from '@/server/db';

/** Rows the ranking looks at: a person's last 200 different links say what they usually open. */
const STAT_ROWS = 200;
/** Rows nobody opened for this long are deleted, and so are old search and question log lines. */
export const RETENTION_DAYS = 180;

type Row<T> = T & Record<string, unknown>;

/** Whether `href` is a Portal path, or an address that belongs to one of the apps (never a stranger's). */
export function isKnownHref(href: string, urls: Readonly<Record<Module, string>>): boolean {
  if (href.startsWith('/')) return !href.startsWith('//');
  return Object.values(urls).some(
    (base) => base !== '' && (href === base || href.startsWith(`${base}/`) || href.startsWith(`${base}?`)),
  );
}

export interface PickInput {
  readonly orgId: string;
  readonly userId: string;
  readonly app: SearchApp;
  readonly kind: SearchKind;
  readonly link: PickedLink;
  /** What was typed when the row was opened. null from the Recent list. */
  readonly query: string | null;
}

/** Counts one more open of a link, and deletes what has gone stale. */
export async function recordPick(db: Database, input: PickInput): Promise<void> {
  await db.execute(sql`
    insert into core.search_pick (org_id, user_id, href, app, kind, title, subtitle)
    values (${input.orgId}::uuid, ${input.userId}::uuid, ${input.link.href}, ${input.app}, ${input.kind}, ${input.link.title}, ${input.link.subtitle})
    on conflict (org_id, user_id, href) do update
      set pick_count = core.search_pick.pick_count + 1,
          last_picked_at = now(),
          title = excluded.title,
          subtitle = excluded.subtitle,
          kind = excluded.kind`);
  if (input.query !== null) {
    await db.execute(sql`
      insert into core.search_shortcut (org_id, user_id, query, href)
      values (${input.orgId}::uuid, ${input.userId}::uuid, ${input.query.toLowerCase()}, ${input.link.href})
      on conflict (org_id, user_id, query, href) do update
        set pick_count = core.search_shortcut.pick_count + 1, last_picked_at = now()`);
  }
  await pruneOld(db, input.orgId, input.userId);
}

async function pruneOld(db: Database, orgId: string, userId: string): Promise<void> {
  const cutoff = sql`now() - make_interval(days => ${RETENTION_DAYS})`;
  await db.execute(
    sql`delete from core.search_pick where org_id = ${orgId}::uuid and user_id = ${userId}::uuid and last_picked_at < ${cutoff}`,
  );
  await db.execute(
    sql`delete from core.search_shortcut where org_id = ${orgId}::uuid and user_id = ${userId}::uuid and last_picked_at < ${cutoff}`,
  );
  await db.execute(sql`delete from core.search_log where org_id = ${orgId}::uuid and created_at < ${cutoff}`);
  await db.execute(sql`delete from core.ask_log where org_id = ${orgId}::uuid and created_at < ${cutoff}`);
}

/** Fewest typed characters for a shortcut: "ac" would match too many habits. */
const MIN_SHORTCUT_LENGTH = 3;

/**
 * The links this person opened after typing something that starts with `query`, that they opened
 * more than once or most often for it. "acm" finds what they opened after "acme". Empty for a
 * very short query.
 */
export async function loadShortcuts(
  db: Database,
  orgId: string,
  userId: string,
  query: string,
): Promise<ReadonlySet<string>> {
  const typed = query.toLowerCase();
  if (typed.length < MIN_SHORTCUT_LENGTH) return new Set();
  const found = await db.execute<Row<{ href: string }>>(sql`
    select href from core.search_shortcut
    where org_id = ${orgId}::uuid and user_id = ${userId}::uuid and left(query, ${typed.length}) = ${typed}
    order by pick_count desc, last_picked_at desc limit 1`);
  return new Set(found.rows.map((row) => row.href));
}

/** What this person opened most lately, for the ranking. */
export async function loadPickStats(
  db: Database,
  orgId: string,
  userId: string,
): Promise<readonly PickStat[]> {
  const found = await db.execute<
    Row<{ href: string; kind: string; pick_count: number; last_picked_at: Date | string }>
  >(sql`
    select href, kind, pick_count, last_picked_at from core.search_pick
    where org_id = ${orgId}::uuid and user_id = ${userId}::uuid
    order by last_picked_at desc limit ${STAT_ROWS}`);
  return found.rows.map((row) => ({
    href: row.href,
    kind: row.kind as SearchKind,
    pickCount: Number(row.pick_count),
    lastPickedAt: new Date(row.last_picked_at),
  }));
}

/**
 * The person's remembered rows in the active organization, newest first, as search rows with their
 * counts. Only apps the organization still has: a row of an app it dropped is kept but not shown.
 */
export async function rememberedRows(
  db: Database,
  input: { orgId: string; userId: string; entitled: readonly Module[]; limit: number },
): Promise<readonly RememberedRow[]> {
  const found = await db.execute<
    Row<{
      href: string;
      app: string;
      kind: string;
      title: string;
      subtitle: string | null;
      pick_count: number;
      last_picked_at: Date | string;
    }>
  >(sql`
    select href, app, kind, title, subtitle, pick_count, last_picked_at from core.search_pick
    where org_id = ${input.orgId}::uuid and user_id = ${input.userId}::uuid
    order by last_picked_at desc limit ${input.limit}`);
  const allowed = new Set<string>(['portal', ...input.entitled]);
  return found.rows
    .filter((row) => allowed.has(row.app))
    .map((row) => ({
      result: {
        id: row.href,
        app: row.app as SearchApp,
        kind: row.kind as SearchKind,
        title: row.title,
        subtitle: row.subtitle,
        href: row.href,
      },
      stat: {
        href: row.href,
        kind: row.kind as SearchKind,
        pickCount: Number(row.pick_count),
        lastPickedAt: new Date(row.last_picked_at),
      },
    }));
}

/** Deletes everything the search remembers about this person, in every organization. */
export async function clearHistory(db: Database, userId: string): Promise<void> {
  await db.execute(sql`delete from core.search_pick where user_id = ${userId}::uuid`);
  await db.execute(sql`delete from core.search_shortcut where user_id = ${userId}::uuid`);
  await db.execute(sql`delete from core.search_log where user_id = ${userId}::uuid`);
  await db.execute(sql`delete from core.ask_log where user_id = ${userId}::uuid`);
}
