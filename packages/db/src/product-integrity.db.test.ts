import { describe, it, expect } from 'vitest';
import { createTestOrg, databaseReady } from './programs/test-support';

const ready = await databaseReady(['core.items', 'core.customers']);
describe.skipIf(!ready)('T-10 product ownership', () => {
  it('scopes depositor and standalone SKUs, retaining products when customer deletion is attempted', async () => {
    const a = await createTestOrg('items-a');
    const b = await createTestOrg('items-b');
    try {
      const [c] = await a.query<{ id: string }>(
        "insert into core.customers(org_id,code,name) values ($1,'C','Test') returning id",
        [a.orgId],
      );
      const add = (orgId: string, sku: string, customerId: string | null) =>
        a.query("insert into core.items(org_id,sku,name,customer_id) values ($1,$2,'Test',$3)", [
          orgId,
          sku,
          customerId,
        ]);
      await add(a.orgId, 'A', null);
      await add(b.orgId, 'A', null);
      await expect(add(a.orgId, ' a ', null)).rejects.toMatchObject({ code: '23505' });
      await add(a.orgId, 'A', c!.id);
      const updated = await a.query(
        `insert into core.items(org_id,sku,name,customer_id) values ($1,'A','New',$2)
        on conflict(org_id,customer_id,sku) do update set name=excluded.name returning name`,
        [a.orgId, c!.id],
      );
      expect(updated).toEqual([{ name: 'New' }]);
      const [unused] = await a.query<{ id: string }>(
        "insert into core.customers(org_id,code,name) values ($1,'U','Unused') returning id",
        [a.orgId],
      );
      expect(await a.query('delete from core.customers where id=$1 returning id', [unused!.id])).toEqual([
        unused,
      ]);
      await expect(add(b.orgId, 'A', c!.id)).rejects.toMatchObject({ code: '23503' });
      await expect(a.query('delete from core.customers where id=$1', [c!.id])).rejects.toMatchObject({
        code: '23503',
      });
      await a.query('delete from core.organization where id=$1', [a.orgId]);
      expect(await a.query('select id from core.items where org_id=$1', [a.orgId])).toEqual([]);
    } finally {
      await Promise.all([a.destroy(), b.destroy()]);
    }
  });
});
