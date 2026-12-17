import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import { deliverSignal, importProgramSignals, publishSignal, reconcileSignalAccess } from '../src';

it.skipIf(!process.env.DATABASE_URL && !process.env.REQUIRE_DB)(
  'D5 holds at view-only, skips locked, expires after 30 days and preserves retry history',
  async () => {
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const org = randomUUID(),
      other = randomUUID();
    const rollback = new Error('rollback');
    try {
      await expect(
        drizzle(pool).transaction(async (tx) => {
          for (const id of [org, other]) {
            await tx.execute(
              sql`insert into core.organization(id,name,slug,created_at) values(${id},'Signals',${id},now())`,
            );
            for (const consumer of ['projects', 'pulse'])
              await tx.execute(
                sql`insert into core.entitlements(id,org_id,module,status,source) values(${randomUUID()},${id},${consumer},'active','manual')`,
              );
          }
          const send = (tenant = org, entity = randomUUID()) =>
            publishSignal(tx, tenant, 'program.changed.v1', entity, { data: {} });
          const receipt = async (id: string | null) =>
            (
              await tx.execute(
                sql`select reason,processed_at is not null as closed from core.event_deliveries where event_id=${id}::uuid`,
              )
            ).rows[0];
          const pending = { reason: null, closed: false },
            held = { reason: 'access_held', closed: false };
          const neighbor = await send(other);
          const locked = await publishSignal(tx, org, 'deal.won_wake.v1', randomUUID(), { title: null });
          await reconcileSignalAccess(tx, org, 'projects', 'locked');
          expect(await receipt(locked)).toEqual({ reason: 'access_locked', closed: true });
          const retry = await send(),
            requeued = await send(),
            parked = await send(),
            delayed = await send();
          await tx.execute(
            sql`update core.event_deliveries set reason='handler_failed',attempts=1 where event_id=${retry}::uuid`,
          );
          await tx.execute(
            sql`update core.event_deliveries set reason='invalid_contract',parked_at=now() where event_id=${parked}::uuid`,
          );
          await tx.execute(
            sql`update core.event_deliveries set available_at=now()+interval '1 day' where event_id=${delayed}::uuid`,
          );
          await tx.execute(sql`insert into core.event_recoveries(org_id,event_id,consumer,actor_id,attempts,reason)
            values(${org},${requeued}::uuid,'pulse',${randomUUID()},5,'handler_failed')`);
          const ordinary = await send(),
            entity = randomUUID(),
            within = await send(org, entity),
            expired = await send(org, entity);
          await tx.execute(
            sql`update core.event_deliveries set available_at=now()-interval '40 days' where event_id=${ordinary}::uuid`,
          );
          await reconcileSignalAccess(tx, org, 'pulse', 'full');
          expect(await receipt(ordinary)).toEqual(pending);
          await reconcileSignalAccess(tx, org, 'pulse', 'read_only');
          expect(await receipt(neighbor)).toEqual(pending);
          for (const id of [ordinary, within, expired, retry, requeued])
            expect(await receipt(id)).toEqual(held);
          await tx.execute(
            sql`update core.event_deliveries set available_at=now()-interval '30 days' where event_id=${expired}::uuid`,
          );
          await tx.execute(
            sql`update core.event_deliveries set available_at=now()-interval '29 days' where event_id=${within}::uuid`,
          );
          const handle = vi.fn(async () => {});
          expect(await deliverSignal(tx, org, 'pulse', async () => false, handle)).toBe('held');
          expect(handle).not.toHaveBeenCalled();
          // Full returns before the sweep. No stale event can be claimed, even via Pulse coalescing.
          expect(await deliverSignal(tx, org, 'pulse', async () => true, handle)).toBe('delivered');
          expect(await receipt(within)).toEqual({ reason: null, closed: true });
          expect(await receipt(expired)).toEqual(held);
          await expect(importProgramSignals(tx, org, handle)).rejects.toThrow('delivery recovery');
          await reconcileSignalAccess(tx, org, 'pulse', 'full');
          expect(await receipt(expired)).toEqual({ reason: 'hold_expired', closed: true });
          expect(await receipt(ordinary)).toEqual(pending);
          expect(await receipt(retry)).toEqual({ reason: 'handler_failed', closed: false });
          expect(await receipt(requeued)).toEqual(pending);
          await reconcileSignalAccess(tx, org, 'pulse', 'locked');
          expect(await receipt(ordinary)).toEqual({ reason: 'access_locked', closed: true });
          expect(await receipt(delayed)).toEqual(pending);
          for (const id of [retry, requeued])
            expect(await receipt(id)).toEqual({ reason: 'access_locked', closed: true });
          expect(
            (await tx.execute(sql`select attempts from core.event_deliveries where event_id=${retry}::uuid`))
              .rows,
          ).toEqual([{ attempts: 1 }]);
          expect(
            (
              await tx.execute(
                sql`select attempts,reason from core.event_recoveries where event_id=${requeued}::uuid`,
              )
            ).rows,
          ).toEqual([{ attempts: 5, reason: 'handler_failed' }]);
          expect(await receipt(parked)).toEqual({ reason: 'invalid_contract', closed: false });
          expect(await receipt(neighbor)).toEqual(pending);
          // A separate tenant has only unattempted rows. The full program import
          // cannot claim a stale receipt between restoration and the next sweep.
          await reconcileSignalAccess(tx, other, 'pulse', 'read_only');
          await tx.execute(
            sql`update core.event_deliveries set available_at=now()-interval '30 days' where event_id=${neighbor}::uuid`,
          );
          expect(await deliverSignal(tx, other, 'pulse', async () => true, handle)).toBe('empty');
          await importProgramSignals(tx, other, handle);
          expect(await receipt(neighbor)).toEqual(held);
          await reconcileSignalAccess(tx, other, 'pulse', 'read_only');
          expect(await receipt(neighbor)).toEqual({ reason: 'hold_expired', closed: true });
          throw rollback;
        }),
      ).rejects.toBe(rollback);
    } finally {
      await pool.end();
    }
  },
  60_000,
);
