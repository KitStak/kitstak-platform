/**
 * `time_entry.approved.v1` from Crew (EVT-06): Pulse answers it with its Crew hours pull, the same
 * pull the timer, the feed and "Sync now" run, which stores a punch once per person, day and labor
 * class. Runs under the database guard, so it also proves the plain role may read this kind.
 * Skipped when no database answers.
 */
import { randomUUID } from 'node:crypto';
import { publishFact } from '@kitstak/events';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestOrg, databaseReady, TEST_DATABASE_URL, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';
import { syncIfStale } from './test-exports';

const fake = vi.hoisted(() => ({
  level: 'full' as 'full' | 'read_only' | 'locked',
  ready: true,
  reads: 0,
}));
vi.mock('@/server/entitlements', async (original) => ({
  ...(await original<typeof import('@/server/entitlements')>()),
  orgPulseAccess: async () => fake.level,
}));
// Crew answers with no approved weeks: this file checks the delivery, not the punches
// (sync-crew.db.test.ts covers those).
vi.mock('@/server/integrations/crew', () => ({
  crewReady: async () => fake.ready,
  crewOwnsTime: async () => fake.ready,
  crewApprovedHours: async () => {
    fake.reads += 1;
    return { available: true, rows: [], weeks: [] };
  },
  crewSuggestedHours: async () => ({ available: true, rows: [] }),
  crewClassWages: async () => ({ available: false, reason: 'not_installed' }),
  crewMarkWagesSent: async () => undefined,
}));

const ready = await databaseReady();

describe.skipIf(!ready)('time_entry.approved.v1 reaches Pulse', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let pool: Pool;

  beforeAll(async () => {
    org = await createTestOrg('pulse-time-ev');
    owner = await org.member('owner', 'Hours Owner');
    pool = new Pool({ connectionString: TEST_DATABASE_URL, max: 2 });
    await pool.query(
      `insert into core.entitlements(id,org_id,module,status,source) values($1,$2,'pulse','active','manual')
       on conflict do nothing`,
      [randomUUID(), org.orgId],
    );
  }, 60_000);
  afterAll(async () => {
    await pool?.end();
    await org?.destroy();
  });
  beforeEach(async () => {
    fake.level = 'full';
    fake.ready = true;
    await pool.query('delete from core.event_outbox where org_id = $1', [org.orgId]);
    await pool.query('update pulse.sync_state set locked_until = null where org_id = $1', [org.orgId]);
  });

  /** The Crew side: what `approveWeek` writes in its own transaction. */
  const approve = async (version: number) => {
    const site = randomUUID();
    expect(
      await publishFact(drizzle(pool), org.orgId, 'time_entry.approved.v1', {
        actorId: null,
        entityId: `${site}:2026-12-06`,
        entityVersion: version,
        payload: {
          siteId: site,
          weekStart: '2026-12-06',
          entries: [
            {
              personId: randomUUID(),
              workDate: '2026-12-07',
              laborClassId: null,
              jobId: null,
              regular: 800,
              overtime: 0,
              doubleTime: 0,
            },
          ],
        },
      }),
    ).toBe('published');
  };
  const receipts = () =>
    pool
      .query<{ closed: boolean; attempts: number; reason: string | null }>(
        `select d.processed_at is not null as closed, d.attempts, d.reason
           from core.event_deliveries d join core.event_outbox e on (e.org_id,e.id)=(d.org_id,d.event_id)
          where d.org_id=$1 and d.consumer='pulse' and e.kind='time_entry.approved.v1' order by e.sequence_no`,
        [org.orgId],
      )
      .then((result) => result.rows);

  it('one Crew pull answers a burst, and a later run reads nothing for it', async () => {
    await approve(1);
    await approve(1);
    await syncIfStale(owner, 'cron');
    expect(await receipts()).toEqual([
      { closed: true, attempts: 0, reason: null },
      { closed: true, attempts: 0, reason: null },
    ]);
    const reads = fake.reads;
    expect(reads).toBeGreaterThan(0);
    await syncIfStale(owner, 'cron');
    expect(fake.reads).toBe(reads);
  });

  it('closes the event without a pull when Crew is not connected', async () => {
    fake.ready = false;
    const reads = fake.reads;
    await approve(1);
    await syncIfStale(owner, 'cron');
    expect(await receipts()).toEqual([{ closed: true, attempts: 0, reason: null }]);
    expect(fake.reads).toBe(reads);
  });

  it('waits while Pulse is view only and runs once access is back (D5)', async () => {
    await approve(1);
    fake.level = 'read_only';
    await syncIfStale(owner, 'cron');
    expect(await receipts()).toEqual([{ closed: false, attempts: 0, reason: null }]);
    fake.level = 'full';
    await syncIfStale(owner, 'cron');
    expect((await receipts())[0]).toMatchObject({ closed: true });
  });

  it('a pull that cannot start is tried again, not lost', async () => {
    await approve(1);
    // Another worker holds the Crew pull.
    await pool.query(
      `insert into pulse.sync_state(org_id, source, locked_until) values($1,'crew',now()+interval '5 minutes')
       on conflict (org_id, source) do update set locked_until = excluded.locked_until`,
      [org.orgId],
    );
    await syncIfStale(owner, 'cron');
    expect(await receipts()).toEqual([{ closed: false, attempts: 1, reason: 'handler_failed' }]);
    await pool.query('update pulse.sync_state set locked_until = null where org_id = $1', [org.orgId]);
    await pool.query(`update core.event_deliveries set available_at=now() where org_id=$1`, [org.orgId]);
    await syncIfStale(owner, 'cron');
    expect((await receipts())[0]).toMatchObject({ closed: true, reason: null });
  });
});
