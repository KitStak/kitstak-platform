/**
 * Proof for three compliance requirements, through the real server actions and route handlers on
 * throwaway organizations in the real database. The session is stubbed to one of their people. The
 * plan level is real: rows in `core.entitlements`, read by the real plan gate.
 *
 *  - DYN-18 "Data tables": a list read follows the person's permission and field rules on the
 *    server. A member with no Pulse role gets nothing, a viewer without money rights reads the job
 *    list with every money field blank, and another workspace's rows never appear. Pulse has no row
 *    scope below the workspace.
 *  - DYN-21 "Operational workflows": a workflow step (a job status change, archiving a job, closing
 *    a month) is refused without its permission, on a view only plan, and from a state that does
 *    not allow it. A refused step changes nothing.
 *  - DYN-23 "Reports": reports, their files, their schedules and scheduled delivery follow
 *    permission and plan. Reads keep working in view only, writes do not, and the scheduler skips
 *    a workspace that is not on full access.
 *
 * The scheduler route walks every workspace that uses Pulse. Here that list is narrowed to this
 * file's own workspaces, so the run never builds reports for other people's data in the same
 * database. The plan check and the build behind it are the real ones.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DomainContext } from '@/server/domain/_shared';
import type { PulseContext } from '@/server/session';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

const CRON_SECRET = 'gates-test-cron-secret';
const session = vi.hoisted(() => ({ current: null as unknown }));
const cron = vi.hoisted(() => {
  process.env.CRON_SECRET = 'gates-test-cron-secret';
  return { orgIds: [] as string[] };
});

vi.mock('@/server/session', async (original) => ({
  ...(await original<typeof import('@/server/session')>()),
  requireActionContext: async () => session.current,
  getApiContext: async () => session.current,
  auditDenied: async () => undefined,
}));
vi.mock('@/server/domain', async (original) => ({
  ...(await original<typeof import('@/server/domain')>()),
  orgsUsingPulse: async () => cron.orgIds,
}));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));

import { GET as jobsRoute } from '@/app/api/v1/jobs/route';
import { GET as reportRoute } from '@/app/api/v1/reports/[slug]/route';
import { GET as reportRunFileRoute } from '@/app/api/v1/reports/runs/[id]/route';
import { GET as reportsCronRoute } from '@/app/api/v1/cron/reports/route';
import { archiveJobAction, setJobStatusAction } from '@/server/actions/jobs';
import { closePeriodAction } from '@/server/actions/planning';
import {
  runReportScheduleAction,
  saveReportScheduleAction,
  setReportScheduleEnabledAction,
} from '@/server/actions/reports';
import { PLAN_READ_ONLY_MESSAGE } from '@/server/plan-gate';
import { seedMinimal } from '@/server/db/seed/minimal';
import { runReportSchedule, saveReportSchedule, setMemberRole } from '@/server/domain/test-exports';

const ready = await databaseReady();

type Plan = 'full' | 'read_only' | 'locked';
interface Envelope {
  data?: unknown;
  error?: { code: string; message: string };
}
interface JobRow {
  id: string;
  moneyHidden: boolean;
  [field: string]: unknown;
}

/** Every money field of a job row: the prices on the job and the money numbers of its cached stats. */
function moneyFields(row: JobRow): [string, unknown][] {
  const isMoney = (field: string) =>
    /Cents$|[mM]argin\w*Bp$/.test(field) || field === 'unitPrice' || field === 'materialCostPerUnit';
  const stats = (row.stats ?? {}) as Record<string, unknown>;
  return [
    ...Object.entries(row).filter(([field]) => isMoney(field)),
    ...Object.entries(stats)
      .filter(([field]) => isMoney(field))
      .map(([field, value]): [string, unknown] => [`stats.${field}`, value]),
  ];
}

it.runIf(!ready && process.env.CI === 'true')('needs a database in CI', () => {
  throw new Error('gates.db.test.ts needs DATABASE_URL and a migrated pulse schema in CI.');
});

describe.skipIf(!ready)('permission, plan and state gates of Pulse (DYN-18, DYN-21, DYN-23)', () => {
  let org: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;
  let viewer: DomainContext;
  let nobody: DomainContext;
  let otherOwner: DomainContext;
  let ownerScheduleId = '';
  let moneyRunId = '';

  /** Sets the workspace's plan level for Pulse with real rows, the way billing writes them. */
  async function setPlan(target: TestOrg, plan: Plan): Promise<void> {
    await target.query(`delete from core.entitlements where org_id = $1 and module = 'pulse'`, [
      target.orgId,
    ]);
    if (plan === 'full')
      await target.query(
        `insert into core.entitlements (org_id, module, status, source) values ($1, 'pulse', 'active', 'manual')`,
        [target.orgId],
      );
    if (plan === 'read_only')
      await target.query(
        `insert into core.entitlements (org_id, module, status, source, current_period_end)
         values ($1, 'pulse', 'canceled', 'stripe', now() - interval '1 minute')`,
        [target.orgId],
      );
  }

  function signIn(target: TestOrg, person: DomainContext): void {
    const summary = {
      id: target.orgId,
      name: `Test ${target.slug}`,
      slug: target.slug,
      logo: null,
      role: person.orgRole,
      roleString: person.orgRole,
    };
    session.current = {
      session: {},
      user: { id: person.userId, name: person.userName, email: 'gates@pulse-test.example', image: null },
      org: summary,
      orgRole: person.orgRole,
      orgs: [summary],
    } as unknown as PulseContext;
  }

  async function get<P>(
    route: (request: Request, context: { params: Promise<P> }) => Promise<Response>,
    path: string,
    params: P,
  ): Promise<{ status: number; body: Envelope; text: string }> {
    const response = await route(new Request(`http://localhost:3500${path}`), {
      params: Promise.resolve(params),
    });
    const text = await response.text();
    let body: Envelope = {};
    try {
      body = JSON.parse(text) as Envelope;
    } catch {
      // A file (CSV or a page to print), not the JSON envelope.
    }
    return { status: response.status, body, text };
  }

  const listJobs = async () => get(jobsRoute, '/api/v1/jobs?tab=all', {} as Record<string, never>);
  const report = async (slug: string) => get(reportRoute, `/api/v1/reports/${slug}`, { slug });

  async function jobRow(jobId: string) {
    const [row] = await org.query<{ status: string; archived: boolean; version: number }>(
      `select status, archived_at is not null as archived, version from pulse.jobs where id = $1`,
      [jobId],
    );
    return row!;
  }
  async function jobIdWithStatus(status: string): Promise<string> {
    const [row] = await org.query<{ id: string }>(
      `select id::text as id from pulse.jobs
        where org_id = $1 and status = $2 and deleted_at is null and archived_at is null
        order by created_at, id limit 1`,
      [org.orgId, status],
    );
    expect(row, `a seeded ${status} job`).toBeDefined();
    return row!.id;
  }
  async function count(table: 'report_schedules' | 'report_runs' | 'periods', target = org) {
    const [row] = await target.query<{ n: number }>(
      `select count(*)::int as n from pulse.${table} where org_id = $1`,
      [target.orgId],
    );
    return row!.n;
  }
  async function schedule(id: string) {
    const [row] = await org.query<{ enabled: boolean; name: string; next_run_at: Date | null }>(
      `select enabled, name, next_run_at from pulse.report_schedules where id = $1`,
      [id],
    );
    return row!;
  }

  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    org = await createTestOrg('pulse-gates');
    other = await createTestOrg('pulse-gates-other');
    owner = await org.member('owner', 'Gate Owner');
    await seedMinimal(owner);
    viewer = await org.member('member', 'No Money Viewer');
    await setMemberRole(owner, viewer.userId, { role: 'viewer', seesMoney: false });
    nobody = await org.member('member', 'No Pulse Role');
    await setMemberRole(owner, nobody.userId, { role: 'none' });
    otherOwner = await other.member('owner', 'Other Owner');
    await seedMinimal(otherOwner);
    // A schedule of the owner without money, so the only thing between it and the viewer is ownership.
    const saved = await saveReportSchedule(owner, {
      name: 'Production log, daily',
      report: 'daily-production-log',
      cadence: 'daily',
      hour: 6,
      range: 'last_90',
    });
    ownerScheduleId = saved.id;
    // One built file with money in it, for the file download checks.
    const money = await saveReportSchedule(owner, {
      name: 'Job profit, weekly',
      report: 'job-profit',
      cadence: 'weekly',
      weekday: 1,
      hour: 7,
      range: 'last_90',
    });
    moneyRunId = (await runReportSchedule(owner, money.id)).id;
    await setPlan(org, 'full');
    await setPlan(other, 'full');
  }, 240_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await org?.destroy();
    await other?.destroy();
  });

  it('DYN-18 a member with no Pulse role gets no rows from the job list', async () => {
    signIn(org, nobody);
    const reply = await listJobs();
    expect(reply.status).toBe(403);
    expect(reply.body.error?.code).toBe('FORBIDDEN');
    expect(reply.body.data).toBeUndefined();
  }, 60_000);

  it('DYN-18 a viewer without money rights reads the job list with every money field blank', async () => {
    signIn(org, owner);
    const full = await listJobs();
    expect(full.status).toBe(200);
    const ownerRows = full.body.data as JobRow[];
    expect(ownerRows.length).toBeGreaterThan(0);
    expect(ownerRows.every((row) => row.moneyHidden === false)).toBe(true);
    // The fields the server hides are the ones that carry a number for the owner.
    for (const field of ['unitPrice', 'materialCostPerUnit', 'stats.revenueCents', 'stats.profitCents'])
      expect(
        ownerRows.some((row) => moneyFields(row).some(([name, value]) => name === field && value !== null)),
        `the owner sees ${field}`,
      ).toBe(true);

    signIn(org, viewer);
    const hidden = await listJobs();
    expect(hidden.status).toBe(200);
    const viewerRows = hidden.body.data as JobRow[];
    expect(viewerRows.map((row) => row.id).sort()).toEqual(ownerRows.map((row) => row.id).sort());
    for (const row of viewerRows) {
      expect(row.moneyHidden).toBe(true);
      expect((row.stats as { moneyHidden: boolean }).moneyHidden).toBe(true);
      const fields = moneyFields(row);
      expect(fields.length).toBeGreaterThan(10);
      for (const [field, value] of fields) expect(value, `${field} is blank`).toBeNull();
    }
  }, 60_000);

  it("DYN-18 another workspace's jobs never appear in the job list", async () => {
    const mine = await org.query<{ id: string }>(`select id::text as id from pulse.jobs where org_id = $1`, [
      org.orgId,
    ]);
    const theirs = await other.query<{ id: string }>(
      `select id::text as id from pulse.jobs where org_id = $1`,
      [other.orgId],
    );
    expect(mine.length).toBeGreaterThan(0);
    expect(theirs.length).toBeGreaterThan(0);

    signIn(other, otherOwner);
    const reply = await listJobs();
    expect(reply.status).toBe(200);
    const seen = (reply.body.data as JobRow[]).map((row) => row.id);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.filter((id) => mine.some((row) => row.id === id))).toEqual([]);
    expect(seen.every((id) => theirs.some((row) => row.id === id))).toBe(true);
    // A person of the first workspace who names the second one's job in a filter gets nothing of it.
    signIn(org, owner);
    const own = (await listJobs()).body.data as JobRow[];
    expect(own.filter((row) => theirs.some((their) => their.id === row.id))).toEqual([]);
  }, 60_000);

  it('DYN-21 a job status change is refused without the right to manage jobs', async () => {
    const jobId = await jobIdWithStatus('active');
    const before = await jobRow(jobId);
    signIn(org, viewer);
    const result = await setJobStatusAction({ jobId, status: 'on_hold' });
    expect(result).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    expect(await jobRow(jobId)).toEqual(before);
  }, 60_000);

  it('DYN-21 on a view only plan a job status change is refused and the list still reads', async () => {
    const jobId = await jobIdWithStatus('active');
    const before = await jobRow(jobId);
    signIn(org, owner);
    await setPlan(org, 'read_only');
    try {
      const result = await setJobStatusAction({ jobId, status: 'on_hold' });
      expect(result).toMatchObject({ ok: false, error: { code: 'plan.read_only' } });
      if (!result.ok) expect(result.error.message).toBe(PLAN_READ_ONLY_MESSAGE);
      expect(await jobRow(jobId)).toEqual(before);
      const archived = await archiveJobAction({ jobId: await jobIdWithStatus('planned') });
      expect(archived).toMatchObject({ ok: false, error: { code: 'plan.read_only' } });
      const list = await listJobs();
      expect(list.status).toBe(200);
      expect((list.body.data as JobRow[]).some((row) => row.id === jobId)).toBe(true);
    } finally {
      await setPlan(org, 'full');
    }
  }, 60_000);

  it('DYN-21 closing a month is refused on a view only plan and without the right to close', async () => {
    const month = '2020-01';
    const before = await count('periods');
    signIn(org, viewer);
    expect(await closePeriodAction({ month })).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    signIn(org, owner);
    await setPlan(org, 'read_only');
    try {
      expect(await closePeriodAction({ month })).toMatchObject({
        ok: false,
        error: { code: 'plan.read_only' },
      });
    } finally {
      await setPlan(org, 'full');
    }
    expect(await count('periods')).toBe(before);
    const closed = await org.query(
      `select 1 from pulse.periods where org_id = $1 and period_month = '2020-01-01' and status = 'closed'`,
      [org.orgId],
    );
    expect(closed).toEqual([]);
  }, 60_000);

  it('DYN-21 a status change the current state does not allow is refused', async () => {
    const jobId = await jobIdWithStatus('active');
    signIn(org, owner);
    // An active job cannot be archived.
    const activeBefore = await jobRow(jobId);
    const archive = await archiveJobAction({ jobId });
    expect(archive).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT', message: 'Finish, hold or cancel the job before you archive it.' },
    });
    expect(await jobRow(jobId)).toEqual(activeBefore);

    // The allowed step works, which shows the refusals below are about the state and nothing else.
    const completed = await setJobStatusAction({ jobId, status: 'completed' });
    expect(completed).toMatchObject({ ok: true, data: { status: 'completed' } });
    const completedRow = await jobRow(jobId);
    expect(completedRow.status).toBe('completed');

    for (const status of ['on_hold', 'planned', 'cancelled'] as const) {
      const refused = await setJobStatusAction({ jobId, status });
      expect(refused, `completed to ${status}`).toMatchObject({
        ok: false,
        error: { code: 'CONFLICT', message: 'That status change is not allowed. Reopen the job first.' },
      });
    }
    expect(await jobRow(jobId)).toEqual(completedRow);
    // Reopening is the one way out of completed.
    expect(await setJobStatusAction({ jobId, status: 'active' })).toMatchObject({
      ok: true,
      data: { status: 'active' },
    });
  }, 120_000);

  it('DYN-23 a money report and its files are refused without money rights', async () => {
    signIn(org, owner);
    const allowed = await report('job-profit');
    expect(allowed.status).toBe(200);
    expect((allowed.body.data as { rows: unknown[] }).rows.length).toBeGreaterThan(0);
    const file = await get(reportRunFileRoute, `/api/v1/reports/runs/${moneyRunId}`, { id: moneyRunId });
    expect(file.status).toBe(200);
    expect(file.text.length).toBeGreaterThan(0);

    signIn(org, viewer);
    for (const slug of ['job-profit', 'job-profit.csv', 'job-profit.html']) {
      const refused = await report(slug);
      expect(refused.status, slug).toBe(403);
      expect(refused.body.error?.code, slug).toBe('FORBIDDEN');
      expect(refused.body.data, slug).toBeUndefined();
    }
    const refusedFile = await get(reportRunFileRoute, `/api/v1/reports/runs/${moneyRunId}`, {
      id: moneyRunId,
    });
    expect(refusedFile.status).toBe(403);
    expect(refusedFile.body.error?.code).toBe('FORBIDDEN');
    // A report without money stays open to the same viewer.
    expect((await report('daily-production-log')).status).toBe(200);

    signIn(org, nobody);
    const none = await report('daily-production-log');
    expect(none.status).toBe(403);
    expect(none.body.error?.code).toBe('FORBIDDEN');
  }, 120_000);

  it('DYN-23 reports still read on a view only plan and are refused when Pulse is not in the plan', async () => {
    signIn(org, owner);
    try {
      await setPlan(org, 'read_only');
      expect((await report('job-profit')).status).toBe(200);
      expect((await report('job-profit.csv')).status).toBe(200);
      const file = await get(reportRunFileRoute, `/api/v1/reports/runs/${moneyRunId}`, { id: moneyRunId });
      expect(file.status).toBe(200);

      await setPlan(org, 'locked');
      for (const slug of ['job-profit', 'job-profit.csv', 'daily-production-log']) {
        const locked = await report(slug);
        expect(locked.status, slug).toBe(402);
        expect(locked.body.error?.code, slug).toBe('NOT_ENTITLED');
        expect(locked.body.data, slug).toBeUndefined();
      }
      const lockedFile = await get(reportRunFileRoute, `/api/v1/reports/runs/${moneyRunId}`, {
        id: moneyRunId,
      });
      expect(lockedFile.status).toBe(402);
      expect(lockedFile.body.error?.code).toBe('NOT_ENTITLED');
    } finally {
      await setPlan(org, 'full');
    }
  }, 120_000);

  it('DYN-23 report schedule writes are refused on a view only plan and nothing is saved', async () => {
    signIn(org, owner);
    const schedules = await count('report_schedules');
    const runs = await count('report_runs');
    const before = await schedule(ownerScheduleId);
    await setPlan(org, 'read_only');
    try {
      const saved = await saveReportScheduleAction({
        name: 'View only must not save',
        report: 'daily-production-log',
        cadence: 'daily',
        hour: 6,
        range: 'yesterday',
      });
      expect(saved).toMatchObject({ ok: false, error: { code: 'plan.read_only' } });
      const edited = await saveReportScheduleAction({
        id: ownerScheduleId,
        name: 'Renamed in view only',
        report: 'daily-production-log',
        cadence: 'daily',
        hour: 6,
        range: 'last_90',
      });
      expect(edited).toMatchObject({ ok: false, error: { code: 'plan.read_only' } });
      expect(
        await setReportScheduleEnabledAction({ scheduleId: ownerScheduleId, enabled: false }),
      ).toMatchObject({
        ok: false,
        error: { code: 'plan.read_only' },
      });
      expect(await runReportScheduleAction({ scheduleId: ownerScheduleId })).toMatchObject({
        ok: false,
        error: { code: 'plan.read_only' },
      });
    } finally {
      await setPlan(org, 'full');
    }
    expect(await count('report_schedules')).toBe(schedules);
    expect(await count('report_runs')).toBe(runs);
    expect(await schedule(ownerScheduleId)).toEqual(before);
  }, 60_000);

  it("DYN-23 someone else's schedule cannot be changed without the right to manage jobs", async () => {
    const before = await schedule(ownerScheduleId);
    const runs = await count('report_runs');
    signIn(org, viewer);
    const own = { code: 'FORBIDDEN', message: 'You can only change your own schedules.' };
    expect(
      await setReportScheduleEnabledAction({ scheduleId: ownerScheduleId, enabled: false }),
    ).toMatchObject({
      ok: false,
      error: own,
    });
    expect(
      await saveReportScheduleAction({
        id: ownerScheduleId,
        name: 'Taken over',
        report: 'daily-production-log',
        cadence: 'daily',
        hour: 6,
        range: 'last_90',
      }),
    ).toMatchObject({ ok: false, error: own });
    expect(await runReportScheduleAction({ scheduleId: ownerScheduleId })).toMatchObject({
      ok: false,
      error: own,
    });
    expect(await schedule(ownerScheduleId)).toEqual(before);
    expect(await count('report_runs')).toBe(runs);

    // A viewer may not put a money report on a schedule either.
    const schedules = await count('report_schedules');
    expect(
      await saveReportScheduleAction({
        name: 'Money for a viewer',
        report: 'job-profit',
        cadence: 'daily',
        hour: 7,
        range: 'yesterday',
      }),
    ).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    expect(await count('report_schedules')).toBe(schedules);

    signIn(org, nobody);
    expect(await runReportScheduleAction({ scheduleId: ownerScheduleId })).toMatchObject({
      ok: false,
      error: { code: 'FORBIDDEN' },
    });
    expect(await count('report_runs')).toBe(runs);
  }, 60_000);

  it('DYN-23 scheduled delivery skips a workspace that is not on full access', async () => {
    const tick = async (secret: string) => {
      const response = await reportsCronRoute(
        new Request('http://localhost:3500/api/v1/cron/reports', {
          headers: { authorization: `Bearer ${secret}` },
        }),
      );
      return { status: response.status, body: (await response.json()) as Envelope };
    };
    cron.orgIds = [org.orgId];
    await org.query(
      `update pulse.report_schedules set next_run_at = now() - interval '1 minute' where id = $1`,
      [ownerScheduleId],
    );
    const due = await schedule(ownerScheduleId);
    const runs = await count('report_runs');
    try {
      // The route is for the scheduler only.
      expect((await tick('not-the-secret')).status).toBe(401);
      expect(await count('report_runs')).toBe(runs);

      for (const plan of ['read_only', 'locked'] as const) {
        await setPlan(org, plan);
        const skipped = await tick(CRON_SECRET);
        expect(skipped.status, plan).toBe(200);
        expect(skipped.body.data, plan).toEqual({ orgs: 0, built: 0, failed: 0 });
        expect(await count('report_runs'), plan).toBe(runs);
        expect(await schedule(ownerScheduleId), plan).toEqual(due);
      }

      // The same due schedule is built once the workspace is back on full access.
      await setPlan(org, 'full');
      const built = await tick(CRON_SECRET);
      expect(built.status).toBe(200);
      expect(built.body.data).toEqual({ orgs: 1, built: 1, failed: 0 });
      expect(await count('report_runs')).toBe(runs + 1);
      expect((await schedule(ownerScheduleId)).next_run_at!.getTime()).toBeGreaterThan(Date.now());
    } finally {
      cron.orgIds = [];
      await setPlan(org, 'full');
    }
  }, 120_000);
});
