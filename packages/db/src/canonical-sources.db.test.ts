import { describe, it, expect } from 'vitest';
import { createTestOrg, databaseReady } from './programs/test-support';
import { resolveIdentity } from './canonical-sources';

const ready = await databaseReady(['core.people', 'core.facilities', 'core.entity_sources']);
describe.skipIf(!ready)('Canonical sources', () => {
  it('resolves explicit aliases only in their own organization and rejects reassignment', async () => {
    const a = await createTestOrg('alias-a');
    const b = await createTestOrg('alias-b');
    try {
      const id = crypto.randomUUID(),
        sourceId = crypto.randomUUID();
      await a.query("insert into core.facilities(org_id,id,name,timezone) values($1,$2,'Facility','UTC')", [
        a.orgId,
        id,
      ]);
      const bind = (orgId: string, source: string) =>
        a.query('insert into core.entity_sources(org_id,source,source_id,facility_id) values($1,$2,$3,$4)', [
          orgId,
          source,
          sourceId,
          id,
        ]);
      await bind(a.orgId, 'crew.sites');
      expect(await resolveIdentity(a.db, a.orgId, 'crew.sites', sourceId)).toEqual({ kind: 'facility', id });
      expect(await resolveIdentity(a.db, b.orgId, 'crew.sites', sourceId)).toBeNull();
      await expect(bind(b.orgId, 'crew.sites')).rejects.toMatchObject({ code: '23503' });
      await expect(bind(a.orgId, 'wms.vendors')).rejects.toMatchObject({ code: '23514' });
      await expect(bind(a.orgId, 'crew.sites')).rejects.toMatchObject({ code: '23505' });
      await expect(
        a.query("insert into core.entity_sources(org_id,source,source_id) values($1,'crew.people',$2)", [
          a.orgId,
          sourceId,
        ]),
      ).rejects.toMatchObject({ code: '23514' });
      await a.query("insert into core.people(org_id,id,first_name,last_name) values($1,$2,'Demo','Person')", [
        a.orgId,
        id,
      ]);
      await a.query(
        "insert into core.entity_sources(org_id,source,source_id,person_id) values($1,'crew.people',$2::text,$2::uuid)",
        [a.orgId, id],
      );
      expect(await resolveIdentity(a.db, a.orgId, 'crew.people', id)).toEqual({ kind: 'person', id });
      await expect(bind(a.orgId, 'unknown')).rejects.toMatchObject({ code: '23514' });
      await a.query('update core.people set deleted_at=now() where org_id=$1', [a.orgId]);
      expect(await resolveIdentity(a.db, a.orgId, 'crew.people', id)).toEqual({ kind: 'person', id });
      await a.query("insert into core.vendors(org_id,id,name) values ($1,$2,'Supplier')", [a.orgId, id]);
      await a.query("insert into core.items(org_id,id,sku,name) values ($1,$2,'SKU','Example')", [
        a.orgId,
        id,
      ]);
      await a.query(
        "insert into core.entity_sources(org_id,source,source_id,vendor_id) values ($1,'wms.vendors',$2,$3)",
        [a.orgId, sourceId, id],
      );
      await a.query(
        "insert into core.entity_sources(org_id,source,source_id,item_id) values ($1,'ledger.items',$2,$3)",
        [a.orgId, sourceId, id],
      );
      expect(await resolveIdentity(a.db, a.orgId, 'wms.vendors', sourceId)).toEqual({ kind: 'vendor', id });
      expect(await resolveIdentity(a.db, a.orgId, 'ledger.items', sourceId)).toEqual({ kind: 'item', id });
      await expect(
        a.query(
          "insert into core.entity_sources(org_id,source,source_id,item_id) values ($1,'pulse.items',' ',$2)",
          [a.orgId, id],
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await a.query('delete from core.organization where id=$1', [a.orgId]);
      expect(await a.query('select source_id from core.entity_sources where org_id=$1', [a.orgId])).toEqual(
        [],
      );
    } finally {
      await Promise.all([a.destroy(), b.destroy()]);
    }
  });
});
