/**
 * `shipment.confirmed.v1` from the warehouse (EVT-06): Pulse answers it by pulling the warehouse
 * again, the same pull the timer and the feed run, so an event and a pull store a shipped day once.
 * Runs under the database guard, so it also proves the plain role may read this kind and no other
 * workspace's. Skipped when no database answers.
 */
import { randomUUID } from 'node:crypto';
import { publishFact } from '@kitstak/events';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestOrg, databaseReady, TEST_DATABASE_URL, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';
import { syncIfStale } from './test-exports';

const access = vi.hoisted(() => ({ level: 'full' as 'full' | 'read_only' | 'locked' }));
vi.mock('@/server/entitlements', async (original) => ({
  ...(await original<typeof import('@/server/entitlements')>()),
  orgPulseAccess: async () => access.level,
}));

// The test workspaces have no warehouse of their own. The pull still runs every step against an
// empty warehouse, which is all this file needs: it checks the delivery, not the shipped rows.
vi.mock('@/server/integrations/detect', async (original) => {
  const actual = await original<typeof import('@/server/integrations/detect')>();
  return {
    ...actual,
    integrationAvailability: async (...args: Parameters<typeof actual.integrationAvailability>) => ({
      ...(await actual.integrationAvailability(...args)),
      wms: true,
    }),
  };
});

const ready = await databaseReady();

describe.skipIf(!ready)('shipment.confirmed.v1 reaches Pulse', () => {
  let org: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;
  let stranger: DomainContext;
  let pool: Pool;

  beforeAll(async () => {
    org = await createTestOrg('pulse-ship-ev');
    other = await createTestOrg('pulse-ship-ev-b');
    owner = await org.member('owner', 'Shipping Owner');
    stranger = await other.member('owner', 'Other Owner');
    pool = new Pool({ connectionString: TEST_DATABASE_URL, max: 2 });
    for (const id of [org.orgId, other.orgId])
      await pool.query(
        `insert into core.entitlements(id,org_id,module,status,source) values($1,$2,'pulse','active','manual')
         on conflict do nothing`,
        [randomUUID(), id],
      );
  }, 60_000);
  afterAll(async () => {
    await pool?.end();
    await org?.destroy();
    await other?.destroy();
  });
  beforeEach(async () => {
    access.level = 'full';
    await pool.query(`delete from core.event_outbox where org_id = any($1::uuid[])`, [
      [org.orgId, other.orgId],
    ]);
    await pool.query('update pulse.sync_state set locked_until = null where org_id = $1', [org.orgId]);
  });

  /** The warehouse side: what `shipOne` writes in its own transaction. */
  const ship = async (orgId = org.orgId) => {
    const order = randomUUID();
    expect(
      await publishFact(drizzle(pool), orgId, 'shipment.confirmed.v1', {
        actorId: null,
        entityId: order,
        entityVersion: 2,
        payload: {
          shipmentOrderId: order,
          customerId: randomUUID(),
          shippedAt: '2026-12-22T15:00:00.000Z',
          carrier: 'UPS',
          tracking: '1Z999',
          units: 12,
          labelCostCents: '845',
          currency: 'USD',
        },
      }),
    ).toBe('published');
    return order;
  };
  const receipts = (orgId = org.orgId) =>
    pool
      .query<{ entity: string; closed: boolean; attempts: number; reason: string | null }>(
        `select e.entity_id as entity, d.processed_at is not null as closed, d.attempts, d.reason
           from core.event_deliveries d join core.event_outbox e on (e.org_id,e.id)=(d.org_id,d.event_id)
          where d.org_id=$1 and d.consumer='pulse' and e.kind='shipment.confirmed.v1' order by e.sequence_no`,
        [orgId],
      )
      .then((result) => result.rows);
  const pulls = () =>
    pool
      .query<{ n: number }>(
        `select count(*)::int as n from pulse.sync_runs where org_id=$1 and source='wms' and trigger='event'`,
        [org.orgId],
      )
      .then((result) => result.rows[0]!.n);

  it('one warehouse pull answers a burst, and a second run does nothing', async () => {
    const before = await pulls();
    const orders = [await ship(), await ship(), await ship()];
    await ship(other.orgId);
    await syncIfStale(owner, 'cron');
    expect(await receipts()).toEqual(
      orders.map((entity) => ({ entity, closed: true, attempts: 0, reason: null })),
    );
    expect(await pulls()).toBe(before + 1);
    // Another workspace's event is not this run's to take.
    expect((await receipts(other.orgId)).map((r) => r.closed)).toEqual([false]);
    await syncIfStale(owner, 'cron');
    expect(await pulls()).toBe(before + 1);
    await syncIfStale(stranger, 'cron');
    expect((await receipts(other.orgId)).map((r) => r.closed)).toEqual([true]);
  });

  it('waits while Pulse is view only and runs once access is back (D5)', async () => {
    const before = await pulls();
    const order = await ship();
    access.level = 'read_only';
    await syncIfStale(owner, 'cron');
    expect(await receipts()).toEqual([{ entity: order, closed: false, attempts: 0, reason: null }]);
    expect(await pulls()).toBe(before);
    access.level = 'full';
    await syncIfStale(owner, 'cron');
    expect((await receipts())[0]).toMatchObject({ closed: true });
    expect(await pulls()).toBe(before + 1);
  });

  it('a pull that cannot finish is tried again, not lost', async () => {
    const order = await ship();
    // Another worker holds the warehouse pull.
    await pool.query(
      `insert into pulse.sync_state(org_id, source, locked_until) values($1,'wms',now()+interval '5 minutes')
       on conflict (org_id, source) do update set locked_until = excluded.locked_until`,
      [org.orgId],
    );
    await syncIfStale(owner, 'cron');
    expect(await receipts()).toEqual([
      { entity: order, closed: false, attempts: 1, reason: 'handler_failed' },
    ]);
    await pool.query('update pulse.sync_state set locked_until = null where org_id = $1', [org.orgId]);
    await pool.query(`update core.event_deliveries set available_at=now() where org_id=$1`, [org.orgId]);
    await syncIfStale(owner, 'cron');
    expect((await receipts())[0]).toMatchObject({ closed: true, reason: null });
  });
});
