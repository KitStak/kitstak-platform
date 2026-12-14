import { it, expect } from 'vitest';
import { createTestOrg, databaseReady } from './programs/test-support';

it.skipIf(!(await databaseReady(['crew.sites', 'pulse.items', 'core.identity_sync_runs'])))(
  'enrolls native rows, refreshes changes and ignores a different org',
  async () => {
    const a = await createTestOrg('sync-source'),
      b = await createTestOrg('sync-other');
    const site = crypto.randomUUID(),
      person = crypto.randomUUID(),
      item = crypto.randomUUID();
    const sync = (id: string) => a.query('select core.reconcile_identities($1) n', [id]);
    try {
      await a.query(
        "insert into crew.sites(id,org_id,code,name,timezone,week_start) values($1,$2,'SHOP','Shop','UTC',1)",
        [site, a.orgId],
      );
      await a.query(
        "insert into crew.people(id,org_id,home_site_id,first_name,last_name,number) values($1,$2,$3,'QA','Tester','123')",
        [person, a.orgId, site],
      );
      await a.query("insert into pulse.items(id,org_id,sku,name) values($1,$2,'T10','Item')", [
        item,
        a.orgId,
      ]);
      await b.query("insert into pulse.items(org_id,sku,name) values($1,'T10','Other')", [b.orgId]);
      expect(await sync(a.orgId)).toEqual([{ n: 3 }]);
      expect(await b.query('select 1 from core.entity_sources where org_id=$1', [b.orgId])).toEqual([]);
      expect(await b.query('select 1 from core.items where org_id=$1', [b.orgId])).toEqual([]);
      expect(await sync(b.orgId)).toEqual([{ n: 1 }]);
      await a.query("update crew.sites set name='Moved' where org_id=$1", [a.orgId]);
      await a.query("update pulse.items set name='Changed' where org_id=$1", [a.orgId]);
      await a.query("update crew.people set first_name='New' where id=$1 and org_id=$2", [person, a.orgId]);
      expect(await sync(a.orgId)).toEqual([{ n: 0 }]);
      expect(await sync(a.orgId)).toEqual([{ n: 0 }]);
      expect(
        await a.query('select first_name,version from core.people where id=$1 and org_id=$2', [
          person,
          a.orgId,
        ]),
      ).toEqual([{ first_name: 'New', version: 2 }]);
      expect(await a.query('select name,version from core.facilities where org_id=$1', [a.orgId])).toEqual([
        { name: 'Moved', version: 2 },
      ]);
      expect(await a.query('select name,version from core.items where org_id=$1', [a.orgId])).toEqual([
        { name: 'Changed', version: 2 },
      ]);
      await a.query("update crew.sites set timezone='Invalid/Zone' where org_id=$1", [a.orgId]);
      await a.query("insert into pulse.items(org_id,sku,name) values($1,'OTHER','Pending')", [a.orgId]);
      await expect(sync(a.orgId)).rejects.toThrow(/Invalid site/);
      expect(await a.query('select name from core.items where org_id=$1', [a.orgId])).toEqual([
        { name: 'Changed' },
      ]);
    } finally {
      await Promise.all([a.destroy(), b.destroy()]);
    }
  },
);
it.skipIf(!(await databaseReady(['crew.sites', 'pulse.sites', 'core.identity_sync_runs'])))(
  'keeps the facility when its Crew site is archived',
  async () => {
    const a = await createTestOrg('sync-archive');
    try {
      const site = crypto.randomUUID(),
        pulse = crypto.randomUUID();
      await a.query(
        "insert into pulse.sites(id,org_id,code,name,timezone) values($1,$2,'SHOP','Shop','UTC')",
        [pulse, a.orgId],
      );
      await a.query(
        "insert into crew.sites(id,org_id,code,name,timezone,week_start,pulse_site_id) values($1,$2,'SHOP','Shop','UTC',1,$3)",
        [site, a.orgId, pulse],
      );
      const sync = () => a.query('select core.reconcile_identities($1) n', [a.orgId]);
      expect(await sync()).toEqual([{ n: 2 }]);
      await a.query('update crew.sites set archived_at=now() where org_id=$1', [a.orgId]);
      expect(await sync()).toEqual([{ n: 0 }]);
      expect(
        await a.query(
          "select facility_id from core.entity_sources where org_id=$1 and source='pulse.sites'",
          [a.orgId],
        ),
      ).toEqual([{ facility_id: site }]);
    } finally {
      await a.destroy();
    }
  },
);
