/**
 * Seed tidy up: agency vendors an older seed made and nothing uses any more. Before the Ledger seed
 * settled on Brightway Staffing for the demo, it made "Northstar Staffing"; that row stayed behind as
 * a second agency with 0 people, which read like broken data on `/people/agencies`.
 * A vendor is archived only when every one of these holds, so real work is never hidden:
 *   its name is in LEGACY_AGENCY_NAMES, temp_agency is its one kind (Ledger does not pay it as a
 *   supplier), no person points at it, it has no agency link, and Ledger has no bill for it.
 */
import 'server-only';
import { sql } from 'drizzle-orm';
import type { Transaction } from '@/server/db';
import { rows, type DomainContext } from '@/server/domain/_shared';

export const LEGACY_AGENCY_NAMES = ['Northstar Staffing'] as const;

export async function archiveStaleAgencies(tx: Transaction, ctx: DomainContext): Promise<number> {
  // Read from the catalog: to_regclass fails outright for a role with no use of the ledger schema.
  const [ledger] = await rows<{ bills: boolean; usable: boolean }>(
    tx,
    sql`select exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'ledger' and c.relname = 'bills') as bills,
               coalesce((select has_schema_privilege(n.oid, 'USAGE') from pg_namespace n where n.nspname = 'ledger'), false) as usable`,
  );
  // Ledger is there but this login cannot see its bills: it cannot prove an agency is unpaid, so it keeps them all.
  if (ledger?.bills && !ledger.usable) return 0;
  const noBills = ledger?.bills
    ? sql`and not exists (select 1 from ledger.bills b where b.org_id = v.org_id and b.vendor_id = v.id)`
    : sql``;
  const names = sql.join(
    LEGACY_AGENCY_NAMES.map((name) => sql`${name}`),
    sql`, `,
  );
  const archived = await rows<{ id: string }>(
    tx,
    sql`update core.vendors v set archived_at = now(), updated_at = now()
         where v.org_id = ${ctx.orgId} and v.archived_at is null and v.deleted_at is null
           and v.name in (${names}) and v.kinds = array['temp_agency']::text[]
           and not exists (select 1 from crew.people p where p.org_id = v.org_id and p.agency_vendor_id = v.id)
           and not exists (select 1 from crew.agency_links l where l.org_id = v.org_id and l.vendor_id = v.id)
           ${noBills}
        returning v.id::text as id`,
  );
  return archived.length;
}
