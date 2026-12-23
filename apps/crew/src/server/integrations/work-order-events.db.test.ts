/**
 * `work_order.released.v1` from the warehouse (EVT-06): Crew answers it with its warehouse pull, the
 * pull the timer and the feed run, so a released work order is one plan input however many times it
 * is announced. Runs under the database guard, so it also proves the plain role may read this kind
 * and close its own receipt. Skipped with no database.
 */
import { randomUUID } from 'node:crypto';
import { publishFact } from '@kitstak/events';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { dbGuardStatus } from '@/server/db/system';
import { createTestOrg, databaseReady, TEST_DATABASE_URL, type TestOrg } from '@/test/db';
import { addDays } from '@/lib/dates';
import { todayInZone, type DomainContext } from '@/server/domain/_shared';
import { ensureSetup } from '@/server/domain/settings';

const TZ = 'America/New_York';
const WAREHOUSE = 'wh-event-test';
// One connection: the pull has to write on the delivery's own connection, not wait for a second one.
vi.hoisted(() => {
  vi.stubEnv('DB_POOL_MAX', '1');
});
const fake = vi.hoisted(() => ({
  level: 'full' as 'full' | 'read_only' | 'locked',
  wms: true,
  wmsOnPlan: true,
  reads: 0,
  work: [] as unknown[],
  during: null as null | (() => Promise<void>),
}));
vi.mock('@/server/entitlements', async (original) => ({
  ...(await original<typeof import('@/server/entitlements')>()),
  orgCrewAccess: async () => fake.level,
  orgSiblingLevels: async () => ({ wms: fake.wmsOnPlan ? 'full' : 'off' }),
}));
vi.mock('./sibling', async (original) => {
  const real = await original<typeof import('./sibling')>();
  const off = { state: 'not_on_plan', readOnly: false, wmsSchema: null } as const;
  return {
    ...real,
    siblingStates: async () => ({
      pulse: off,
      projects: off,
      crm: off,
      wms: fake.wms ? { state: 'connected', readOnly: false, wmsSchema: 'wms' } : off,
    }),
  };
});
vi.mock('./readers', async (original) => ({
  ...(await original<typeof import('./readers')>()),
  readWmsSetup: async () => ({ available: true, warehouses: [], users: [] }),
  readWmsWork: async () => {
    fake.reads += 1;
    await fake.during?.();
    return { available: true, rows: fake.work };
  },
}));

const { syncIfStale } = await import('./sync');

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;

describe.skipIf(!ready)('work_order.released.v1 reaches Crew', { timeout: 60_000 }, () => {
  let org: TestOrg;
  let owner: DomainContext;
  let pool: Pool;
  const due = addDays(todayInZone(TZ), 2);

  beforeAll(async () => {
    org = await createTestOrg('crew-wo-ev');
    owner = await org.member('owner', 'Release Owner');
    pool = new Pool({ connectionString: TEST_DATABASE_URL, max: 2 });
    await pool.query(
      `insert into core.entitlements(id,org_id,module,status,source) values($1,$2,'crew','active','manual')`,
      [randomUUID(), org.orgId],
    );
    const site = (await ensureSetup(owner.orgId, { timezone: TZ })).defaultSite.id;
    await pool.query('update crew.sites set wms_warehouse_id = $1 where org_id = $2 and id = $3', [
      WAREHOUSE,
      org.orgId,
      site,
    ]);
  });
  afterAll(async () => {
    await pool?.query('delete from core.event_outbox where org_id = $1', [org.orgId]);
    await pool?.end();
    await org?.destroy();
  });
  beforeEach(async () => {
    fake.level = 'full';
    fake.wms = true;
    fake.wmsOnPlan = true;
    fake.work = [];
    fake.during = null;
    await pool.query('delete from core.event_outbox where org_id = $1', [org.orgId]);
    await pool.query('update crew.sync_state set locked_until = null where org_id = $1', [org.orgId]);
  });

  /** The warehouse side: what allocation writes in its own transaction. */
  const release = async (workOrder: string, version: number) => {
    fake.work = [
      {
        ref: `wms_wo:${workOrder}`,
        kind: 'work_order',
        warehouseId: WAREHOUSE,
        date: due,
        label: 'Build 40 kits',
        units: 40,
        code: 'WO-1',
      },
    ];
    expect(
      await publishFact(drizzle(pool), org.orgId, 'work_order.released.v1', {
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
          warehouseId: WAREHOUSE,
          dueOn: due,
        },
      }),
    ).toBe('published');
  };
  const receipts = () =>
    pool
      .query<{ closed: boolean; attempts: number; reason: string | null }>(
        `select d.processed_at is not null as closed, d.attempts, d.reason
           from core.event_deliveries d join core.event_outbox e on (e.org_id,e.id)=(d.org_id,d.event_id)
          where d.org_id=$1 and d.consumer='crew' and e.kind='work_order.released.v1' order by e.sequence_no`,
        [org.orgId],
      )
      .then((result) => result.rows);
  const inputs = (workOrder: string) =>
    pool
      .query<{ n: number }>(
        'select count(*)::int as n from crew.plan_inputs where org_id = $1 and wms_ref = $2',
        [org.orgId, `wms_wo:${workOrder}`],
      )
      .then((result) => result.rows[0]!.n);

  it('stores a released work order once for the event, a repeat and a later pull', async () => {
    const workOrder = randomUUID();
    await release(workOrder, 3);
    await release(workOrder, 5);
    const reads = fake.reads;
    await syncIfStale(owner, 'cron');
    expect(await receipts()).toEqual([
      { closed: true, attempts: 0, reason: null },
      { closed: true, attempts: 0, reason: null },
    ]);
    expect(fake.reads).toBe(reads + 1);
    expect(await inputs(workOrder)).toBe(1);
    // The timed pull finds the same work order and adds nothing.
    await pool.query(
      `update crew.sync_state set last_run_at = now() - interval '1 hour' where org_id = $1 and source = 'wms'`,
      [org.orgId],
    );
    await syncIfStale(owner, 'cron');
    expect(fake.reads).toBe(reads + 2);
    expect(await inputs(workOrder)).toBe(1);
  });

  it('closes the event without a pull when the plan does not let Crew use the warehouse', async () => {
    fake.wms = false;
    fake.wmsOnPlan = false;
    const reads = fake.reads;
    await release(randomUUID(), 1);
    await syncIfStale(owner, 'cron');
    expect(await receipts()).toEqual([{ closed: true, attempts: 0, reason: null }]);
    expect(fake.reads).toBe(reads);
  });

  it('keeps the event when the warehouse check failed, and pulls once it answers', async () => {
    // The state reader reports "not here" for a failed check; the plan still has the warehouse.
    fake.wms = false;
    await release(randomUUID(), 1);
    await syncIfStale(owner, 'cron');
    expect(await receipts()).toEqual([{ closed: false, attempts: 1, reason: 'handler_failed' }]);
    fake.wms = true;
    await pool.query(`update core.event_deliveries set available_at=now() where org_id=$1`, [org.orgId]);
    await syncIfStale(owner, 'cron');
    expect((await receipts())[0]).toMatchObject({ closed: true, reason: null });
  });

  it('waits while Crew is view only and runs once access is back (D5)', async () => {
    await release(randomUUID(), 1);
    fake.level = 'read_only';
    await syncIfStale(owner, 'cron');
    expect(await receipts()).toEqual([{ closed: false, attempts: 0, reason: null }]);
    fake.level = 'full';
    await syncIfStale(owner, 'cron');
    expect((await receipts())[0]).toMatchObject({ closed: true });
  });

  it('a pull that cannot start is tried again, not lost', async () => {
    await release(randomUUID(), 1);
    // Another worker holds the warehouse pull.
    await pool.query(
      `insert into crew.sync_state(org_id, source, locked_until) values($1,'wms',now()+interval '5 minutes')
       on conflict (org_id, source) do update set locked_until = excluded.locked_until`,
      [org.orgId],
    );
    await syncIfStale(owner, 'cron');
    expect(await receipts()).toEqual([{ closed: false, attempts: 1, reason: 'handler_failed' }]);
    await pool.query('update crew.sync_state set locked_until = null where org_id = $1', [org.orgId]);
    await pool.query(`update core.event_deliveries set available_at=now() where org_id=$1`, [org.orgId]);
    await syncIfStale(owner, 'cron');
    expect((await receipts())[0]).toMatchObject({ closed: true, reason: null });
  });

  // F-152: a worker that outlives its lease must not give back the lease of the worker after it.
  it('a pull that ran past its lease leaves the next worker its lease and its result', async () => {
    // The timer's pull, which runs outside a delivery: nothing waits in the outbox.
    await pool.query(
      `insert into crew.sync_state(org_id, source) values($1,'wms')
       on conflict (org_id, source) do update set locked_until = null, last_run_at = null`,
      [org.orgId],
    );
    const before = fake.reads;
    // While the first pull reads the warehouse its lease runs out and a second worker takes it.
    fake.during = async () => {
      fake.during = null;
      await pool.query(
        `update crew.sync_state set locked_until = now() + interval '5 minutes', last_status = 'theirs'
          where org_id = $1 and source = 'wms'`,
        [org.orgId],
      );
    };
    await syncIfStale(owner, 'cron');
    expect(fake.reads).toBe(before + 1);
    const state = await pool.query<{ held: boolean; last_status: string }>(
      `select locked_until > now() as held, last_status from crew.sync_state where org_id = $1 and source = 'wms'`,
      [org.orgId],
    );
    expect(state.rows).toEqual([{ held: true, last_status: 'theirs' }]);
  });

  // DATA-07: the worker that held the pull is gone and never gave its lease back.
  it('a pull whose worker was lost is taken over once its five minute lease runs out', async () => {
    await release(randomUUID(), 1);
    await pool.query(
      `insert into crew.sync_state(org_id, source, locked_until) values($1,'wms',now()+interval '5 minutes')
       on conflict (org_id, source) do update set locked_until = excluded.locked_until`,
      [org.orgId],
    );
    await syncIfStale(owner, 'cron');
    expect(await receipts()).toEqual([{ closed: false, attempts: 1, reason: 'handler_failed' }]);
    // Nobody clears the lease. Time passes it.
    await pool.query(
      `update crew.sync_state set locked_until = now() - interval '1 second' where org_id = $1 and source = 'wms'`,
      [org.orgId],
    );
    await pool.query(`update core.event_deliveries set available_at=now() where org_id=$1`, [org.orgId]);
    await syncIfStale(owner, 'cron');
    expect((await receipts())[0]).toMatchObject({ closed: true, reason: null });
    const state = await pool.query<{ free: boolean; last_status: string }>(
      `select locked_until is null as free, last_status from crew.sync_state where org_id = $1 and source = 'wms'`,
      [org.orgId],
    );
    expect(state.rows).toEqual([{ free: true, last_status: 'ok' }]);
  });
});
