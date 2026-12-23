/**
 * `work_order.released.v1` from the warehouse (EVT-06): Pulse answers it by pulling the warehouse
 * again, the same pull the timer and the feed run, which keys a work order's job and built units by
 * the work order. Runs under the database guard, so it also proves the plain role may read this
 * kind. Skipped when no database answers.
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

describe.skipIf(!ready)('work_order.released.v1 reaches Pulse', () => {
  let org: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;
  let stranger: DomainContext;
  let pool: Pool;

  beforeAll(async () => {
    org = await createTestOrg('pulse-wo-ev');
    other = await createTestOrg('pulse-wo-ev-b');
    owner = await org.member('owner', 'Release Owner');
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

  /** The warehouse side: what allocation writes in its own transaction. */
  const release = async (workOrder: string, version: number, orgId = org.orgId) =>
    expect(
      await publishFact(drizzle(pool), orgId, 'work_order.released.v1', {
        actorId: null,
        entityId: workOrder,
        entityVersion: version,
        payload: {
          workOrderId: workOrder,
          code: 'WO-1',
          buildId: null,
          customerId: randomUUID(),
          kitItemId: 'kit-1',
          quantity: 40,
          warehouseId: 'wh-1',
          dueOn: '2026-12-28',
        },
      }),
    ).toBe('published');
  const receipts = (orgId = org.orgId) =>
    pool
      .query<{ closed: boolean; attempts: number; reason: string | null }>(
        `select d.processed_at is not null as closed, d.attempts, d.reason
           from core.event_deliveries d join core.event_outbox e on (e.org_id,e.id)=(d.org_id,d.event_id)
          where d.org_id=$1 and d.consumer='pulse' and e.kind='work_order.released.v1' order by e.sequence_no`,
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

  it('one warehouse pull answers a release and its repeat, and another workspace keeps its own', async () => {
    const before = await pulls();
    const workOrder = randomUUID();
    await release(workOrder, 3);
    await release(workOrder, 5);
    await release(randomUUID(), 1, other.orgId);
    await syncIfStale(owner, 'cron');
    expect(await receipts()).toEqual([
      { closed: true, attempts: 0, reason: null },
      { closed: true, attempts: 0, reason: null },
    ]);
    expect(await pulls()).toBe(before + 1);
    expect((await receipts(other.orgId)).map((r) => r.closed)).toEqual([false]);
    await syncIfStale(stranger, 'cron');
    expect((await receipts(other.orgId)).map((r) => r.closed)).toEqual([true]);
  });

  it('waits while Pulse is view only and runs once access is back (D5)', async () => {
    await release(randomUUID(), 1);
    access.level = 'read_only';
    await syncIfStale(owner, 'cron');
    expect(await receipts()).toEqual([{ closed: false, attempts: 0, reason: null }]);
    access.level = 'full';
    await syncIfStale(owner, 'cron');
    expect((await receipts())[0]).toMatchObject({ closed: true });
  });
});
