/**
 * An alias records the canonical ID of an app extension. Operational relationships
 * still use record_links. Server callers must check the source permission and
 * scope (including WMS client scope) before resolving an ID.
 */
import { sql } from 'drizzle-orm';
import { queryFirst, type Executor } from './programs/executor';

export const entitySourceKinds = {
  'wms.warehouses': 'facility',
  'crew.sites': 'facility',
  'pulse.sites': 'facility',
  'crew.people': 'person',
  'wms.users': 'person',
  'wms.vendors': 'vendor',
  'wms.products': 'item',
  'pulse.items': 'item',
  'ledger.items': 'item',
} as const;
export type EntitySource = keyof typeof entitySourceKinds;

/** Historical resolution includes archived identities. Check active status separately before new work. */
export async function resolveIdentity(db: Executor, orgId: string, source: EntitySource, sourceId: string) {
  const row = await queryFirst<{ id: string }>(
    db,
    sql`
 select coalesce(facility_id,person_id,vendor_id,item_id)::text as id
 from core.entity_sources where org_id=${orgId}::uuid and source=${source} and source_id=${sourceId}`,
  );
  return row ? { kind: entitySourceKinds[source], id: row.id } : null;
}
