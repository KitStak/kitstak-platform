import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { expect, it, vi } from 'vitest';
import { publishFact, publishSignal } from '@kitstak/events';
import { reconcileWorkspaceSignals } from './signal-access';

it.skipIf(!process.env.DATABASE_URL && !process.env.REQUIRE_DB)(
  'reconciles Pulse without setup, reading plan and organization switches fresh on each tick',
  async () => {
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const client = await pool.connect(),
      orgId = randomUUID();
    try {
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
      const rollback = new Error('rollback');
      await expect(
        drizzle(client).transaction(async (tx) => {
          await client.query(
            "insert into core.organization(id,name,slug,created_at) values($1,'Test',$2,now())",
            [orgId, orgId],
          );
          await client.query(
            "insert into core.entitlements(id,org_id,module,status,source) values($1,$2,'pulse','past_due','manual')",
            [randomUUID(), orgId],
          );
          const send = () => publishSignal(tx, orgId, 'program.changed.v1', randomUUID(), { data: {} });
          const receipt = async (id: string | null) =>
            (
              await client.query(
                'select reason,processed_at is not null as closed from core.event_deliveries where event_id=$1',
                [id],
              )
            ).rows[0];
          const first = await send();
          await reconcileWorkspaceSignals(client, orgId);
          expect(await receipt(first)).toEqual({ reason: 'access_held', closed: false });
          await client.query("update core.entitlements set status='active' where org_id=$1", [orgId]);
          await reconcileWorkspaceSignals(client, orgId);
          expect(await receipt(first)).toEqual({ reason: null, closed: false });
          await client.query(
            "insert into core.capability_settings(org_id,capability,enabled) values($1,'pulse.app',false)",
            [orgId],
          );
          await reconcileWorkspaceSignals(client, orgId);
          expect(await receipt(first)).toEqual({ reason: 'access_locked', closed: true });
          await client.query('delete from core.capability_settings where org_id=$1', [orgId]);
          const second = await send();
          await client.query('delete from core.entitlements where org_id=$1', [orgId]);
          await reconcileWorkspaceSignals(client, orgId);
          expect(await receipt(second)).toEqual({ reason: 'access_locked', closed: true });
          throw rollback;
        }),
      ).rejects.toBe(rollback);
      expect((await client.query('select id from core.organization where id=$1', [orgId])).rowCount).toBe(0);
    } finally {
      vi.unstubAllEnvs();
      client.release();
      await pool.end();
    }
  },
  60_000,
);

it.skipIf(!process.env.DATABASE_URL && !process.env.REQUIRE_DB)(
  "holds, frees and closes Crew's workflow deliveries with its access (D5)",
  async () => {
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const client = await pool.connect(),
      orgId = randomUUID();
    try {
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
      const rollback = new Error('rollback');
      await expect(
        drizzle(client).transaction(async (tx) => {
          await client.query(
            "insert into core.organization(id,name,slug,created_at) values($1,'Test',$2,now())",
            [orgId, orgId],
          );
          await client.query(
            "insert into core.entitlements(id,org_id,module,status,source) values($1,$2,'crew','past_due','manual')",
            [randomUUID(), orgId],
          );
          const workOrder = randomUUID();
          expect(
            await publishFact(tx, orgId, 'work_order.released.v1', {
              actorId: null,
              entityId: workOrder,
              entityVersion: 1,
              payload: {
                workOrderId: workOrder,
                code: 'WO-1',
                buildId: null,
                customerId: randomUUID(),
                kitItemId: 'kit-1',
                quantity: 5,
                warehouseId: 'wh-1',
                dueOn: null,
              },
            }),
          ).toBe('published');
          const receipt = async () =>
            (
              await client.query(
                `select d.reason,d.processed_at is not null as closed from core.event_deliveries d
                 join core.event_outbox e on (e.org_id,e.id)=(d.org_id,d.event_id)
                 where d.org_id=$1 and d.consumer='crew' and e.kind='work_order.released.v1'`,
                [orgId],
              )
            ).rows;
          await reconcileWorkspaceSignals(client, orgId);
          expect(await receipt()).toEqual([{ reason: 'access_held', closed: false }]);
          await client.query("update core.entitlements set status='active' where org_id=$1", [orgId]);
          await reconcileWorkspaceSignals(client, orgId);
          expect(await receipt()).toEqual([{ reason: null, closed: false }]);
          await client.query('delete from core.entitlements where org_id=$1', [orgId]);
          await reconcileWorkspaceSignals(client, orgId);
          expect(await receipt()).toEqual([{ reason: 'access_locked', closed: true }]);
          throw rollback;
        }),
      ).rejects.toBe(rollback);
    } finally {
      vi.unstubAllEnvs();
      client.release();
      await pool.end();
    }
  },
);
