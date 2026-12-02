/**
 * A few of the organization's own customer and job type names, for the rotating hints in the home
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
const NO_NAMES: SearchHintNames = { customers: [], jobTypes: [] };

function names(rows: readonly { name: unknown }[]): string[] {
  return rows.map((row) => (typeof row.name === 'string' ? row.name : '')).filter((name) => name.trim().length > 0);
}

export async function getSearchHintNames(orgId: string): Promise<SearchHintNames> {
  try {
    const installed = await db.execute<{ pulse_clients: boolean; pulse_job_types: boolean }>(sql`
      select to_regclass('pulse.clients') is not null as pulse_clients,
             to_regclass('pulse.job_types') is not null as pulse_job_types`);
    const has = installed.rows[0];

    const pulseClients = has?.pulse_clients
      ? sql`union select name from pulse.clients where org_id = ${orgId} and status = 'active'`
      : sql``;
    const customers = await db.execute<{ name: unknown }>(sql`
      select name from (
        select name from core.customers where org_id = ${orgId}
        ${pulseClients}
      ) as names
      order by random()
      limit ${NAMES_PER_KIND}`);

    const jobTypes = has?.pulse_job_types
      ? await db.execute<{ name: unknown }>(sql`
          select name from pulse.job_types
           where org_id = ${orgId} and archived_at is null
           order by random()
           limit ${NAMES_PER_KIND}`)
      : { rows: [] };

    return { customers: names(customers.rows), jobTypes: names(jobTypes.rows) };
  } catch (error: unknown) {
    console.error('[portal] search hint names query failed', error);
    return NO_NAMES;
  }
}
