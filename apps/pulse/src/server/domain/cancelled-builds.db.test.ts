/**
 * Fix list F-73: Pulse lines that still hold the output of cancelled builds. The GLOVE fixture
 * feeds a per unit job through the real program sync; then one build is cancelled in an open month
 * (November), two in a month closed in Pulse (October, one with labor on the day) and one in a month
 * closed through Ledger (September). The dry run lists all three and writes nothing, an apply takes the open month line
 * off through the sync and leaves the closed ones, and the closed months flag fixes the Pulse
 * closed month (reopen, fix, close again) but never the Ledger one. Skipped with no database.
 */
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestOrg, databaseReady, TEST_DATABASE_URL, type TestOrg } from '@/test/db';
import {
  seedGloveFixture,
  type GloveFixture,
  type TestOrg as PmTestOrg,
} from '../../../../../packages/db/src/programs/test-support';
import type { DomainContext } from './_shared';

vi.mock('@/server/integrations/detect', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/server/integrations/detect')>();
  return { ...real, integrationAvailability: async () => ({ crm: false, wms: false, projects: true }) };
});

const domain = await import('./test-exports');
const ready = (await databaseReady()) && (await pmReady());

async function pmReady(): Promise<boolean> {
  if (!TEST_DATABASE_URL) return false;
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  try {
    await client.connect();
    const result = await client.query(
      "select to_regclass('pm.build_output') is not null and to_regclass('core.record_links') is not null as ok",
    );
    return Boolean(result.rows[0]?.ok);
  } catch {
    return false;
  } finally {
    await client.end().catch(() => undefined);
  }
}

describe.skipIf(!ready)('backfill of lines that hold output of cancelled builds', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let pool: pg.Pool;
  let glove: GloveFixture;
  let job: { id: string; number: string };
  const cancelled: Record<
    'open' | 'closed' | 'labor' | 'ledger',
    { buildId: string; ref: string; revenue: string }
  > = {} as never;

  const q = <T extends pg.QueryResultRow>(text: string, values: unknown[] = []) => org.query<T>(text, values);
  const liveLine = async (ref: string) =>
    (
      await q<{ units: string; revenue: string; hours: string }>(
        `select units_good::text as units, base_revenue_cents::text as revenue, hours::text as hours from pulse.production_entries where org_id = $1 and source_ref = $2 and deleted_at is null`,
        [org.orgId, ref],
      )
    )[0] ?? null;
  const jobRevenue = async () => Number((await domain.getJob(owner, job.number)).stats.revenueCents);

  /** A build of the program with output on `date` and no time logged, so its line has no labor. */
  const buildOn = async (date: string) => {
    const [row] = await q<{ build_id: string }>(
      `select o.build_id::text from pm.build_output o
        where o.program_id = $1 and o.work_date = $2 and o.deleted_at is null
          and not exists (select 1 from pm.time_entries te where te.task_id = o.build_id and te.deleted_at is null)
        order by o.build_id limit 1`,
      [glove.programId, date],
    );
    return row!.build_id;
  };

  beforeAll(async () => {
    org = await createTestOrg('pulse-cancelled-builds');
    owner = await org.member('owner', 'Backfill Owner');
    pool = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 2 });
    const shim: PmTestOrg = {
      orgId: org.orgId,
      userId: owner.userId,
      pool,
      db: null as unknown as PmTestOrg['db'],
      query: async (text, values) => (await pool.query(text, values)).rows,
      tx: async (fn) => {
        const client = await pool.connect();
        try {
          await client.query('begin');
          const result = await fn(client);
          await client.query('commit');
          return result;
        } catch (error) {
          await client.query('rollback').catch(() => undefined);
          throw error;
        } finally {
          client.release();
        }
      },
      addUser: async () => owner.userId,
      destroy: async () => undefined,
    };
    glove = await seedGloveFixture(shim, { output: true });
    const client = await domain.createClient(owner, { name: 'Gripwell Safety Supply' });
    const made = await domain.createJob(owner, {
      name: 'Glove program',
      clientId: client.id,
      kind: 'ongoing',
      pricingModel: 'per_unit',
      unitLabel: 'kits',
      status: 'active',
      startDate: '2026-09-01',
    });
    job = { id: made.id, number: made.number };
    await domain.linkProgramToJob(owner, job.id, glove.programId);
    await q(
      `update pm.build_output set posting = 'program_job', pulse_job_id = $2 where program_id = $1 and deleted_at is null and posting <> 'build_job'`,
      [glove.programId, job.id],
    );
    // Two hours of labor on an October build, so its day keeps a labor only line once cancelled.
    const laborBuild = await buildOn('2026-10-21');
    await q(
      `insert into pm.time_entries (org_id, project_id, task_id, user_id, started_at, ended_at, duration_minutes, billable)
       values ($1, $2, $3, $4, '2026-10-21 14:00+00', '2026-10-21 16:00+00', 120, true)`,
      [org.orgId, glove.programId, laborBuild, owner.userId],
    );
    const [first] = await domain.runSync(owner, 'projects');
    expect(first?.status, first?.message).toBe('ok');

    for (const [which, date] of [
      ['open', '2026-11-18'],
      ['closed', '2026-10-20'],
      ['ledger', '2026-09-22'],
    ] as const) {
      const buildId = await buildOn(date);
      const ref = `pmb:${buildId}:${date}`;
      const line = await liveLine(ref);
      expect(Number(line?.units)).toBeGreaterThan(0);
      cancelled[which] = { buildId, ref, revenue: line!.revenue };
    }
    const laborRef = `pmb:${laborBuild}:2026-10-21`;
    const laborLine = await liveLine(laborRef);
    expect(laborLine).toMatchObject({ hours: '2.00' });
    cancelled.labor = { buildId: laborBuild, ref: laborRef, revenue: laborLine!.revenue };
    // October closed in Pulse, September closed through Ledger.
    await q(
      `insert into pulse.periods (org_id, period_month, status, closed_at, closed_by, closed_via) values
         ($1, '2026-10-01', 'closed', now(), $2, 'pulse'), ($1, '2026-09-01', 'closed', now(), $2, 'ledger')`,
      [org.orgId, owner.userId],
    );
    await q(`update pm.tasks set status_id = $2 where id = any($1::uuid[])`, [
      Object.values(cancelled).map((row) => row.buildId),
      glove.statusCancelled,
    ]);
  }, 180_000);

  afterAll(async () => {
    await pool?.end().catch(() => undefined);
    await org?.destroy();
  });

  it('dry run lists the open and the closed month lines with totals and writes nothing', async () => {
    const result = await domain.backfillCancelledBuildLines(owner);
    expect(result.applied).toBe(false);
    expect(result.before.lines.map((line) => line.ref).sort()).toEqual(
      [cancelled.open.ref, cancelled.closed.ref, cancelled.labor.ref, cancelled.ledger.ref].sort(),
    );
    expect(result.before.open).toMatchObject({ lines: 1, revenueCents: cancelled.open.revenue });
    expect(result.before.closed).toMatchObject({
      lines: 3,
      revenueCents: String(
        BigInt(cancelled.closed.revenue) + BigInt(cancelled.labor.revenue) + BigInt(cancelled.ledger.revenue),
      ),
    });
    expect(result.before.lines.every((line) => line.jobNumber === job.number)).toBe(true);
    expect(result.before.lines.find((line) => line.ref === cancelled.labor.ref)?.action).toBe('zero_output');
    expect(result.before.lines.filter((line) => line.action === 'remove')).toHaveLength(3);
    expect(result.closedLeft.map((left) => left.month)).toEqual(['2026-09', '2026-10']);
    expect(result.closedLeft[0]?.reason).toMatch(/Ledger/);
    expect(await liveLine(cancelled.open.ref)).not.toBeNull();
    expect(await liveLine(cancelled.closed.ref)).not.toBeNull();
  }, 60_000);

  it('apply takes the open month line off through the sync and leaves the closed months alone', async () => {
    const revenueBefore = await jobRevenue();
    const result = await domain.backfillCancelledBuildLines(owner, { apply: true });
    expect(result.sync?.status, result.sync?.message).toBe('ok');
    expect(await liveLine(cancelled.open.ref)).toBeNull();
    expect(await liveLine(cancelled.closed.ref)).toMatchObject({ revenue: cancelled.closed.revenue });
    expect(await liveLine(cancelled.ledger.ref)).toMatchObject({ revenue: cancelled.ledger.revenue });
    expect(result.after.open.lines).toBe(0);
    expect(result.after.lines.map((line) => line.month).sort()).toEqual(['2026-09', '2026-10', '2026-10']);
    expect(result.closedFixed.lines).toBe(0);
    expect(await jobRevenue()).toBe(revenueBefore - Number(cancelled.open.revenue));
    const [october] = await q<{ status: string; reopen_reason: string | null }>(
      `select status, reopen_reason from pulse.periods where org_id = $1 and period_month = '2026-10-01'`,
      [org.orgId],
    );
    expect(october).toEqual({ status: 'closed', reopen_reason: null });
  }, 120_000);

  it('runs again with nothing new to do', async () => {
    const result = await domain.backfillCancelledBuildLines(owner, { apply: true });
    expect(result.sync).toBeNull();
    expect(result.after.lines).toHaveLength(3);
  }, 60_000);

  it('with the closed months flag, reopens, fixes and closes October again, and never touches the Ledger month', async () => {
    const revenueBefore = await jobRevenue();
    const result = await domain.backfillCancelledBuildLines(owner, {
      apply: true,
      includeClosed: true,
      reason: 'F-73 cancelled DUDE builds',
    });
    expect(result.closedFixed).toEqual({
      months: ['2026-10'],
      lines: 2,
      revenueCents: String(BigInt(cancelled.closed.revenue) + BigInt(cancelled.labor.revenue)),
    });
    expect(await liveLine(cancelled.closed.ref)).toBeNull();
    // The build day with labor keeps its hours; its units and revenue are gone.
    expect(await liveLine(cancelled.labor.ref)).toEqual({ units: '0.000', revenue: '0', hours: '2.00' });
    expect(await liveLine(cancelled.ledger.ref)).toMatchObject({ revenue: cancelled.ledger.revenue });
    expect(result.after.lines.map((line) => line.ref)).toEqual([cancelled.ledger.ref]);
    expect(result.closedLeft).toEqual([
      expect.objectContaining({ month: '2026-09', lines: 1, reason: expect.stringMatching(/Ledger/) }),
    ]);
    expect(await jobRevenue()).toBe(
      revenueBefore - Number(cancelled.closed.revenue) - Number(cancelled.labor.revenue),
    );

    const periods = await q<{
      month: string;
      status: string;
      closed_via: string;
      reopen_reason: string | null;
    }>(
      `select to_char(period_month, 'YYYY-MM') as month, status, closed_via, reopen_reason from pulse.periods where org_id = $1 order by period_month`,
      [org.orgId],
    );
    expect(periods).toEqual([
      { month: '2026-09', status: 'closed', closed_via: 'ledger', reopen_reason: null },
      {
        month: '2026-10',
        status: 'closed',
        closed_via: 'pulse',
        reopen_reason: 'F-73 cancelled DUDE builds',
      },
    ]);
    const log = await q<{ verb: string }>(
      `select verb from pulse.activity where org_id = $1 and meta->>'via' = 'cancelled_build_backfill' order by created_at, verb`,
      [org.orgId],
    );
    expect(log.map((row) => row.verb).sort()).toEqual(['period.closed', 'period.reopened', 'sync.updated']);

    // A closed month still refuses an ordinary write once the backfill closed it again.
    await expect(
      q(
        `update pulse.production_entries set note = 'x' where org_id = $1 and work_date = '2026-10-21' and deleted_at is null`,
        [org.orgId],
      ),
    ).rejects.toMatchObject({ code: 'KP001' });

    const again = await domain.backfillCancelledBuildLines(owner, { apply: true, includeClosed: true });
    expect(again.closedFixed.lines).toBe(0);
    expect(again.after.lines.map((line) => line.ref)).toEqual([cancelled.ledger.ref]);
  }, 120_000);
});
