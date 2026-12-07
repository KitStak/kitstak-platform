/**
 * Fix list F-73: Pulse lines that still hold the output of cancelled builds. The GLOVE fixture
 * feeds a per unit job through the real program sync; then one build is cancelled in an open month
 * (November), two in a month closed in Pulse (October, one with labor on the day) and one in a month
 * closed through Ledger (September). The dry run lists them all with the credits it would post and
 * writes nothing. An apply takes the open month line off through the sync and leaves the closed
 * ones. With the credit flag, each closed month gets one credit on the job, dated today in the open
 * month, while the closed months and their lines stay exactly as they were. A second run posts
 * nothing. Skipped with no database.
 */
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestOrg, databaseReady, TEST_DATABASE_URL, type TestOrg } from '@/test/db';
import {
  seedGloveFixture,
  type GloveFixture,
  type TestOrg as PmTestOrg,
} from '../../../../../packages/db/src/programs/test-support';
import { todayInZone, type DomainContext } from './_shared';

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
  /** Today in the workspace time zone: the day a credit is dated. */
  const today = async () => {
    const [row] = await q<{ timezone: string }>(`select timezone from pulse.settings where org_id = $1`, [
      org.orgId,
    ]);
    return todayInZone(row?.timezone ?? 'UTC');
  };
  const credits = async () =>
    q<{
      id: string;
      job_id: string;
      kind: string;
      source: string;
      source_ref: string;
      revenue_date: string;
      amount: string;
      meta: { entryIds?: string[] };
    }>(
      `select id, job_id, kind, source, source_ref, to_char(revenue_date, 'YYYY-MM-DD') as revenue_date, amount_cents::text as amount, meta
         from pulse.revenue_entries where org_id = $1 and source_ref like 'pmb-credit:%' and deleted_at is null order by source_ref`,
      [org.orgId],
    );
  /** Every row of the closed months (September, October) of the job, as stored. */
  const closedRows = async () =>
    q(
      `select id, source_ref, units_good::text, units_scrap::text, hours::text, base_revenue_cents::text, labor_cost_cents::text, version, updated_at, deleted_at
         from pulse.production_entries where org_id = $1 and job_id = $2 and work_date < '2026-11-01' order by id`,
      [org.orgId, job.id],
    );
  /** The rollup rows of the closed months for the job. */
  const closedFacts = async () =>
    q(
      `select to_char(work_date, 'YYYY-MM-DD') as d, site_id, kind, amount_cents::text, units_good::text, hours::text
         from pulse.fact_days where org_id = $1 and job_id = $2 and work_date < '2026-11-01' order by 1, 2, 3`,
      [org.orgId, job.id],
    );
  const periods = async () =>
    q(
      `select to_char(period_month, 'YYYY-MM') as month, status, closed_via, closed_at, reopened_at, reopen_reason, updated_at
         from pulse.periods where org_id = $1 order by period_month`,
      [org.orgId],
    );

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

  it('dry run lists the open and the closed month lines with the credits it would post, and writes nothing', async () => {
    const result = await domain.backfillCancelledBuildLines(owner);
    expect(result.applied).toBe(false);
    expect(result.creditsPosted).toBe(false);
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
    expect(result.before.credited.lines).toBe(0);
    expect(
      result.before.lines.every((line) => line.jobNumber === job.number && line.creditRef === null),
    ).toBe(true);
    expect(result.before.lines.find((line) => line.ref === cancelled.labor.ref)?.action).toBe('zero_output');
    expect(result.creditDate).toBe(await today());
    expect(result.creditBlocked).toBeNull();
    expect(
      result.credits.map((credit) => [credit.month, credit.jobNumber, credit.lines, credit.amountCents]),
    ).toEqual([
      ['2026-09', job.number, 1, String(-BigInt(cancelled.ledger.revenue))],
      [
        '2026-10',
        job.number,
        2,
        String(-(BigInt(cancelled.closed.revenue) + BigInt(cancelled.labor.revenue))),
      ],
    ]);
    expect(
      result.credits.every(
        (credit) =>
          credit.revenueDate === result.creditDate && credit.ref.startsWith(`pmb-credit:${job.id}:`),
      ),
    ).toBe(true);
    expect(result.closedLeft.map((left) => left.month)).toEqual(['2026-09', '2026-10']);
    expect(await liveLine(cancelled.open.ref)).not.toBeNull();
    expect(await liveLine(cancelled.closed.ref)).not.toBeNull();
    expect(await credits()).toEqual([]);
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
    expect(result.creditsPosted).toBe(false);
    expect(result.credits).toHaveLength(2);
    expect(await credits()).toEqual([]);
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

  it('refuses to credit when the current month is closed, and changes nothing', async () => {
    const month = `${(await today()).slice(0, 7)}-01`;
    await q(
      `insert into pulse.periods (org_id, period_month, status, closed_at, closed_by, closed_via) values ($1, $2, 'closed', now(), $3, 'pulse')`,
      [org.orgId, month, owner.userId],
    );
    try {
      const dry = await domain.backfillCancelledBuildLines(owner, { creditClosed: true });
      expect(dry.creditBlocked).toMatch(/is closed/);
      await expect(
        domain.backfillCancelledBuildLines(owner, { apply: true, creditClosed: true }),
      ).rejects.toThrow(/is closed.*Nothing was changed/);
      expect(await credits()).toEqual([]);
    } finally {
      await q(`delete from pulse.periods where org_id = $1 and period_month = $2`, [org.orgId, month]);
    }
  }, 60_000);

  it('with the credit flag, posts one credit per job and closed month in the open month and leaves the closed months as they are', async () => {
    const revenueBefore = await jobRevenue();
    const rowsBefore = await closedRows();
    const factsBefore = await closedFacts();
    const periodsBefore = await periods();
    const date = await today();
    const result = await domain.backfillCancelledBuildLines(owner, { apply: true, creditClosed: true });
    expect(result.sync).toBeNull();
    expect(result.creditsPosted).toBe(true);
    const octoberCents = -(BigInt(cancelled.closed.revenue) + BigInt(cancelled.labor.revenue));
    const septemberCents = -BigInt(cancelled.ledger.revenue);
    expect(result.credits.map((credit) => [credit.month, credit.amountCents, credit.revenueDate])).toEqual([
      ['2026-09', String(septemberCents), date],
      ['2026-10', String(octoberCents), date],
    ]);

    const posted = await credits();
    expect(posted.map((row) => [row.job_id, row.kind, row.source, row.revenue_date, row.amount])).toEqual(
      result.credits.map((credit) => [job.id, 'credit', 'system', date, credit.amountCents]),
    );
    expect(posted.map((row) => row.source_ref)).toEqual(result.credits.map((credit) => credit.ref));
    expect(posted.find((row) => row.amount === String(octoberCents))?.meta.entryIds).toHaveLength(2);

    // Closed months: same rows, same values, still closed, never reopened.
    expect(await closedRows()).toEqual(rowsBefore);
    expect(factsBefore.length).toBeGreaterThan(0);
    expect(await closedFacts()).toEqual(factsBefore);
    expect(await periods()).toEqual(periodsBefore);
    expect(await liveLine(cancelled.labor.ref)).toMatchObject({
      hours: '2.00',
      revenue: cancelled.labor.revenue,
    });
    expect(await jobRevenue()).toBe(revenueBefore + Number(octoberCents + septemberCents));

    // The lines are listed as credited, no longer as waiting.
    expect(result.after.closed.lines).toBe(0);
    expect(result.after.credited).toMatchObject({
      lines: 3,
      revenueCents: String(-(octoberCents + septemberCents)),
    });
    expect(result.after.lines.every((line) => line.creditRef !== null)).toBe(true);
    expect(result.after.credits.map((credit) => [credit.ref, credit.stale])).toEqual(
      posted.map((row) => [row.source_ref, false]),
    );
    expect(result.closedLeft).toEqual([]);

    const log = await q<{ verb: string; meta: { refs?: string[] }; after: { amountCents?: string } }>(
      `select verb, meta, after from pulse.activity where org_id = $1 and meta->>'via' = 'cancelled_build_backfill' order by created_at`,
      [org.orgId],
    );
    expect(log.map((row) => row.verb)).toEqual(['revenue.logged', 'revenue.logged']);
    expect(log.map((row) => String(row.after.amountCents)).sort()).toEqual(
      [String(octoberCents), String(septemberCents)].sort(),
    );
    expect(log.flatMap((row) => row.meta.refs ?? []).sort()).toEqual(
      [cancelled.closed.ref, cancelled.labor.ref, cancelled.ledger.ref].sort(),
    );
    const reopened = await q(`select 1 from pulse.activity where org_id = $1 and verb like 'period.%'`, [
      org.orgId,
    ]);
    expect(reopened).toEqual([]);
  }, 120_000);

  it('a second credit run posts nothing new', async () => {
    const revenueBefore = await jobRevenue();
    const before = await credits();
    const result = await domain.backfillCancelledBuildLines(owner, { apply: true, creditClosed: true });
    expect(result.credits).toEqual([]);
    expect(result.before.closed.lines).toBe(0);
    expect(result.before.credited.lines).toBe(3);
    expect(await credits()).toEqual(before);
    expect(await jobRevenue()).toBe(revenueBefore);
  }, 60_000);
});
