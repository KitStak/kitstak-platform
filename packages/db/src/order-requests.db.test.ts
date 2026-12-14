import { it, expect, vi } from 'vitest';
import { createTestOrg, databaseReady, seedGloveFixture } from './programs/test-support';
import { requestOrder, fulfillOrder } from './order-requests';
it.skipIf(!(await databaseReady(['core.order_requests', 'pm.builds'])))(
  'binds the build, customer, actor and tenant, rolls back failures and serializes retries',
  async () => {
    const a = await createTestOrg('handoff');
    try {
      const { db, orgId, userId, query: q } = a;
      const { programId: containerId, statusTodo, variants } = await seedGloveFixture(a);
      const customerId = crypto.randomUUID(),
        sourceId = crypto.randomUUID();
      await q("insert into core.customers(id,org_id,name,code) values($1,$2,'Client','X')", [
        customerId,
        orgId,
      ]);
      await q('update pm.projects set crm_customer_id=$1 where id=$2', [customerId, containerId]);
      await a.tx(async (client) => {
        await client.query(
          "insert into pm.tasks(id,org_id,project_id,number,title,status_id,position,kind) values($1,$2,$3,1,'Build',$4,'a1','build')",
          [sourceId, orgId, containerId, statusTodo],
        );
        await client.query(
          "insert into pm.builds(task_id,org_id,container_id,program_id,variant_id,build_date,planned_qty,built_qty,planned_from) values($1,$2,$3,$3,$4,current_date,5,0,'schedule')",
          [sourceId, orgId, containerId, Object.values(variants)[0]],
        );
      });
      const req = { orgId, userId, source: 'build' as const, containerId, sourceId, customerId };
      expect(await requestOrder(db, { ...req, containerId: crypto.randomUUID() })).toBeNull();
      const old = (await requestOrder(db, req))!;
      expect(old.issued).toBe(true);
      expect(await requestOrder(db, req)).toMatchObject({ id: old.id, issued: false });
      const create = vi.fn(async () => ({ id: crypto.randomUUID() }));
      const send = (id: string, who = { orgId, userId }, client: string = customerId) =>
        db.transaction((tx) => fulfillOrder(tx, who, 'build', id, client, create));
      expect(await send(old.id, { orgId: crypto.randomUUID(), userId })).toBeNull();
      expect(await send(old.id, { orgId, userId: await a.addUser() })).toBeNull();
      expect(await send(old.id, undefined, crypto.randomUUID())).toBeNull();
      await q('update core.order_requests set expires_at=now() where id=$1', [old.id]);
      expect(await send(old.id)).toBeNull();
      const { id, issued } = (await requestOrder(db, req))!;
      expect(issued).toBe(true);
      expect(id).not.toEqual(old.id);
      await q('update pm.builds set built_qty=5 where task_id=$1', [sourceId]);
      expect(await send(id)).toBeNull();
      expect(create).not.toHaveBeenCalled();
      await q('update pm.builds set built_qty=0 where task_id=$1', [sourceId]);
      create.mockRejectedValueOnce(new Error('stock'));
      await expect(send(id)).rejects.toThrow('stock');
      const winners = (await Promise.all([send(id), send(id)])).filter(Boolean);
      expect(winners).toHaveLength(1);
      expect(await requestOrder(db, req)).toMatchObject({ issued: false, target_id: winners[0]?.id });
      expect(
        await q('select to_id from core.record_links where org_id=$1 and from_id=$2', [orgId, sourceId]),
      ).toEqual([{ to_id: winners[0]?.id }]);
    } finally {
      await a.destroy();
    }
  },
);
