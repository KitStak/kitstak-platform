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
      expect(await sync(b.orgId)).toEqual([{ n: 0 }]);
      expect(await sync(a.orgId)).toEqual([{ n: 3 }]);
      await a.query("update crew.people set first_name='New' where id=$1 and org_id=$2", [person, a.orgId]);
      expect(await sync(a.orgId)).toEqual([{ n: 0 }]);
      expect(await sync(a.orgId)).toEqual([{ n: 0 }]);
      expect(
        await a.query('select first_name,version from core.people where id=$1 and org_id=$2', [
          person,
          a.orgId,
        ]),
      ).toEqual([{ first_name: 'New', version: 2 }]);
    } finally {
      await Promise.all([a.destroy(), b.destroy()]);
    }
  },
);
