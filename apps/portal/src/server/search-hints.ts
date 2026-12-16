/**
 * A few of the organization's own customer names, for the rotating hints in the home
 * page search box (lib/search-hints.ts). Customers come from the shared registry (core.customers,
 * which the WMS and CRM fill) and from Pulse clients; job types from Pulse. An app that is not
 * installed in this database, or a query that fails, gives no names: the box then shows general
 * questions, and the home page never breaks over a hint.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import type { SearchHintNames } from '@/lib/search-hints';
import { db } from '@/server/db';

/** Enough names for a varied set of hints, few enough to keep the query cheap. */
const NAMES_PER_KIND = 12;
const NO_NAMES: SearchHintNames = { customers: [] };

function names(rows: readonly { name: unknown }[]): string[] {
  return rows
    .map((row) => (typeof row.name === 'string' ? row.name : ''))
    .filter((name) => name.trim().length > 0);
}

export async function getSearchHintNames(
  orgId: string,
  access: { directory: boolean; pulse: boolean },
): Promise<SearchHintNames> {
  if (!access.directory && !access.pulse) return NO_NAMES;
  try {
    const installed = await db.execute<{ pulse_clients: boolean }>(sql`
      select to_regclass('pulse.clients') is not null as pulse_clients`);
    const has = installed.rows[0];

    const pulseClients =
      access.pulse && has?.pulse_clients
        ? sql`union select name from pulse.clients where org_id = ${orgId} and status = 'active' and deleted_at is null`
        : sql``;
    const customers = await db.execute<{ name: unknown }>(sql`
      select name from (
        select name from core.customers where ${access.directory} and org_id = ${orgId} and deleted_at is null
        ${pulseClients}
      ) as names
      order by random()
      limit ${NAMES_PER_KIND}`);

    return { customers: names(customers.rows) };
  } catch (error: unknown) {
    console.error('[portal] search hint names query failed', error);
    return NO_NAMES;
  }
}
