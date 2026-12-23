/**
 * Proof for three compliance requirements, through the real server actions and route handlers,
 * where the plan gate lives. Only the session is stood in. The plan level is set with real
 * `core.entitlements` rows, and the permission check, the org scope and the database guard are the
 * real ones. Throwaway workspaces on the local database, removed at the end.
 *
 *   - DYN-18 "Data tables": a list read follows the reader's permission and row scope on the
 *     server. A person with no Crew role is refused, a supervisor gets their own site, a lead
 *     their own crew, an owner every site, and nobody another workspace's rows.
 *   - DYN-21 "Operational workflows": a step of the hours workflow (approve, fix a punch, send to
 *     payroll, reopen) is refused without its permission, on a view only plan, when Crew is not in
 *     the plan, and from a state that does not allow it. A refused step changes nothing.
 *   - DYN-23 "Reports": Crew has no reports module. Its report outputs are the CSV exports
 *     (`export:run`) and the payroll files (`export:payroll`). They follow the permission, the row
 *     scope and the plan: a download is a read, so it works in view only and is locked when Crew is
 *     not in the plan.
 *
 * The domain rules behind these steps have their own tests (approvals, scoped users, people,
 * export everything). This file covers the same rules at the entry points a browser calls.
 * Skipped with no database.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { addDays } from '@/lib/dates';
import { weekStartOf, zonedToUtc } from '@/lib/time/zone';
import type { DomainContext } from '@/server/domain/_shared';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

const session = vi.hoisted(() => ({ current: null as unknown }));

vi.mock('@/server/session', async (original) => ({
  ...(await original<object>()),
  requireActionContext: async () => session.current,
  getApiContext: async () => session.current,
  auditDenied: async () => undefined,
}));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: () => undefined }));

const { dbGuardStatus } = await import('@/server/db/system');
const { db } = await import('@/server/db');
const { withOrg } = await import('@/server/db/scope');
const { todayInZone } = await import('@/server/domain/_shared');
const { approveWeek, readTimesheet } = await import('@/server/domain/approvals');
const { createPerson } = await import('@/server/domain/people');
const { recordPunch } = await import('@/server/domain/punches');
const { setMemberRole } = await import('@/server/domain/roles');
const { ensureSetup } = await import('@/server/domain/settings');
const { createSite } = await import('@/server/domain/sites');
const { approveWeekAction, createExportAction, editPunchAction, previewExportAction, reopenWeekAction } =
  await import('@/server/actions/time');
const { createPersonAction, findPeopleAction, updatePersonAction } = await import('@/server/actions/people');
const { createShiftAction } = await import('@/server/actions/schedule');
const weekRoute = await import('@/app/api/v1/time/week/route');
const hoursRoute = await import('@/app/api/v1/export/hours.csv/route');
const peopleRoute = await import('@/app/api/v1/export/people.csv/route');
const payrollRoute = await import('@/app/api/v1/payroll/[file]/route');

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const TZ = 'America/New_York';

type Plan = 'full' | 'view_only' | 'missing';
interface Envelope<T> {
  readonly data?: T;
  readonly error?: { readonly code: string; readonly message: string };
}
type Sheet = Awaited<ReturnType<typeof readTimesheet>>;

it.runIf(!ready && process.env.CI === 'true')('needs a database in CI', () => {
  throw new Error('gates.db.test.ts needs DATABASE_URL and a migrated crew schema in CI.');
});

describe.skipIf(!ready)('Crew gates at the actions and routes', { timeout: 120_000 }, () => {
  let org: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;
  let payroll: DomainContext;
  let supervisor: DomainContext;
  let lead: DomainContext;
  let viewer: DomainContext;
  let noRole: DomainContext;
  let stranger: DomainContext;
  let siteA: string;
  let siteB: string;
  let otherSite: string;
  /** A1 and A2 work at site A (A1 is on the lead's crew), B1 at site B, L is the lead's own person. */
  const ids = { a1: '', a2: '', b1: '', leadPerson: '', otherPerson: '' };
  const numbers = { a1: 'GA-7101', a2: 'GA-7102', b1: 'GB-7201', leadPerson: 'GA-7100', other: 'GO-7901' };
  const today = todayInZone(TZ);
  /** Two weeks ago, Sunday: a week that is over. Site A's week is approved in the tests. */
  const W = addDays(weekStartOf(today, 0), -14);
  /** Last week: over, with hours, and never approved here. */
  const W2 = addDays(W, 7);

  /** Signs the next calls in as this person, in their own workspace. */
  function as(person: DomainContext): void {
    const summary = {
      id: person.orgId,
      name: `Test ${person.orgSlug}`,
      slug: person.orgSlug,
      logo: null,
      role: person.orgRole,
      roleString: person.orgRole,
    };
    session.current = {
      session: {},
      user: { id: person.userId, name: person.userName, email: 'gates@crew-test.example', image: null },
      org: summary,
      orgRole: person.orgRole,
      orgs: [summary],
    };
  }

  /**
   * Runs `work` with the plan gate enforced and the main workspace at this plan level, from real
   * `core.entitlements` rows. Outside this helper the suite runs with the allow all switch on.
   */
  async function onPlan<T>(plan: Plan, work: () => Promise<T>): Promise<T> {
    const clear = () =>
      org.query(`delete from core.entitlements where org_id = $1 and module = 'crew'`, [org.orgId]);
    await clear();
    if (plan === 'full')
      await org.query(
        `insert into core.entitlements (org_id, module, status, source) values ($1, 'crew', 'active', 'manual')`,
        [org.orgId],
      );
    if (plan === 'view_only')
      await org.query(
        `insert into core.entitlements (org_id, module, status, source, current_period_end)
           values ($1, 'crew', 'canceled', 'stripe', now() - interval '1 minute')`,
        [org.orgId],
      );
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    try {
      return await work();
    } finally {
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
      await clear();
    }
  }

  const noParams = { params: Promise.resolve({}) };
  async function getJson<T>(
    handler: (request: Request, route: typeof noParams) => Promise<Response>,
    path: string,
  ): Promise<{ status: number; body: Envelope<T> }> {
    const response = await handler(new Request(`http://localhost${path}`), noParams);
    return { status: response.status, body: (await response.json()) as Envelope<T> };
  }
  const getWeek = (siteId: string, week: string) =>
    getJson<Sheet>(weekRoute.GET, `/api/v1/time/week?site=${siteId}&week=${week}`);

  /** A file download: the status, the error code of a refusal, and the first column of every row. */
  async function getFile(response: Response) {
    const type = response.headers.get('content-type') ?? '';
    if (response.status !== 200 || !type.startsWith('text/csv')) {
      const body = (await response.json()) as Envelope<never>;
      return { status: response.status, code: body.error?.code ?? null, header: '', keys: [] as string[] };
    }
    const lines = (await response.text()).split(/\r?\n/).filter((line) => line.length > 0);
    return {
      status: 200,
      code: null,
      header: lines[0] ?? '',
      keys: lines.slice(1).map((line) => line.split(',')[0]!),
    };
  }
  const hoursFile = async () =>
    getFile(
      await hoursRoute.GET(
        new Request(`http://localhost/api/v1/export/hours.csv?from=${W}&to=${today}`),
        noParams,
      ),
    );
  const peopleFile = async () =>
    getFile(
      await peopleRoute.GET(new Request('http://localhost/api/v1/export/people.csv?status=all'), noParams),
    );
  const payrollFile = async (exportId: string) =>
    getFile(
      await payrollRoute.GET(new Request(`http://localhost/api/v1/payroll/${exportId}.csv`), {
        params: Promise.resolve({ file: `${exportId}.csv` }),
      }),
    );

  const approvalOf = async (siteId: string, weekStart: string) =>
    (
      await org.query<{ status: string; approve_count: number }>(
        'select status, approve_count from crew.week_approvals where org_id = $1 and site_id = $2 and week_start = $3',
        [org.orgId, siteId, weekStart],
      )
    )[0] ?? null;
  const count = async (table: 'punches' | 'punch_edits' | 'payroll_exports' | 'people' | 'shifts') =>
    (
      await org.query<{ n: number }>(`select count(*)::int as n from crew.${table} where org_id = $1`, [
        org.orgId,
      ])
    )[0]!.n;
  const firstNameOf = async (target: TestOrg, personId: string) =>
    (
      await target.query<{ first_name: string }>('select first_name from crew.people where id = $1', [
        personId,
      ])
    )[0]!.first_name;

  const punch = (personId: string, siteId: string, kind: 'in' | 'out', when: Date) =>
    withOrg(owner.orgId, () =>
      db.transaction((tx) =>
        recordPunch(tx, owner.orgId, {
          personId,
          siteId,
          kind,
          breakKind: null,
          at: when,
          source: 'web',
          createdBy: owner.userId,
        }),
      ),
    );
  /** One plain day, 08:00 to 12:00, on the Monday of the week. */
  const workDay = async (personId: string, siteId: string, week: string) => {
    const date = addDays(week, 1);
    await punch(personId, siteId, 'in', zonedToUtc(date, '08:00', TZ));
    await punch(personId, siteId, 'out', zonedToUtc(date, '12:00', TZ));
  };
  /** Every warning of a week ticked "OK as is", as the approve box sends it. */
  const ticked = async (siteId: string, week: string) =>
    (await readTimesheet(owner, { siteId, week })).warnings.map((issue) => ({
      personId: issue.personId,
      workDate: issue.workDate,
    }));
  const approveInput = async (siteId: string, week: string) => ({
    siteId,
    weekStart: week,
    accepted: await ticked(siteId, week),
  });
  const addPunchInput = (personId: string, week: string) => ({
    personId,
    workDate: addDays(week, 2),
    action: 'add' as const,
    kind: 'in' as const,
    time: '09:00',
    reasonCode: 'forgot_in' as const,
    reason: 'Forgot to clock in',
  });
  const exportInput = (siteId: string, week: string) => ({
    weeks: [{ siteId, weekStart: week }],
    layout: 'generic_week' as const,
  });
  const renameInput = (personId: string) => ({
    personId,
    version: 1,
    person: {
      firstName: 'Renamed',
      lastName: 'Gate',
      kind: 'employee' as const,
      status: 'active' as const,
      language: 'en' as const,
    },
  });

  beforeAll(async () => {
    org = await createTestOrg('crew-gates');
    other = await createTestOrg('crew-gates-other');
    owner = await org.member('owner', 'Gates Owner');
    payroll = await org.member('member', 'Gates Payroll');
    supervisor = await org.member('member', 'Gates Supervisor');
    lead = await org.member('member', 'Gates Lead');
    viewer = await org.member('member', 'Gates Viewer');
    noRole = await org.member('member', 'Gates No Role');
    stranger = await other.member('owner', 'Gates Other Owner');
    siteA = (await ensureSetup(owner.orgId, { timezone: TZ })).defaultSite.id;
    siteB = (await createSite(owner, { code: 'GB2', name: 'Gates B', timezone: TZ, weekStart: 0 })).id;
    otherSite = (await ensureSetup(stranger.orgId, { timezone: TZ })).defaultSite.id;
    await setMemberRole(owner, { userId: payroll.userId, role: 'payroll' });
    await setMemberRole(owner, { userId: supervisor.userId, role: 'supervisor', siteIds: [siteA] });
    await setMemberRole(owner, { userId: lead.userId, role: 'lead' });
    await setMemberRole(owner, { userId: viewer.userId, role: 'viewer' });
    await setMemberRole(owner, { userId: noRole.userId, role: 'none' });
    ids.leadPerson = (
      await createPerson(owner, {
        number: numbers.leadPerson,
        firstName: 'Gatelena',
        lastName: 'Lead',
        homeSiteId: siteA,
        userId: lead.userId,
      })
    ).id;
    ids.a1 = (
      await createPerson(owner, {
        number: numbers.a1,
        firstName: 'Gatealma',
        lastName: 'Siteone',
        homeSiteId: siteA,
        leadPersonId: ids.leadPerson,
      })
    ).id;
    ids.a2 = (
      await createPerson(owner, {
        number: numbers.a2,
        firstName: 'Gatealdo',
        lastName: 'Siteone',
        homeSiteId: siteA,
      })
    ).id;
    ids.b1 = (
      await createPerson(owner, {
        number: numbers.b1,
        firstName: 'Gatebea',
        lastName: 'Sitetwo',
        homeSiteId: siteB,
      })
    ).id;
    ids.otherPerson = (
      await createPerson(stranger, {
        number: numbers.other,
        firstName: 'Gateolga',
        lastName: 'Elsewhere',
        homeSiteId: otherSite,
      })
    ).id;
    for (const week of [W, W2]) {
      await workDay(ids.a1, siteA, week);
      await workDay(ids.a2, siteA, week);
      await workDay(ids.b1, siteB, week);
    }
    // Site B's first week is approved from the start, so the hours file has a row from each site.
    await approveWeek(owner, await approveInput(siteB, W));
  }, 240_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await org?.destroy();
    await other?.destroy();
  });

  describe('DYN-18: list reads follow the permission and the row scope', () => {
    it('DYN-18 a person with no Crew role is refused the week list and the people lookup', async () => {
      as(noRole);
      const week = await getWeek(siteA, W);
      expect(week.status).toBe(403);
      expect(week.body.error?.code).toBe('FORBIDDEN');
      expect(week.body.data).toBeUndefined();
      const found = await findPeopleAction({ q: 'Gate' });
      expect(found).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    });

    it('DYN-18 a viewer may look people up but is refused the week list of time cards', async () => {
      as(viewer);
      const week = await getWeek(siteA, W);
      expect(week.status).toBe(403);
      expect(week.body.error?.code).toBe('FORBIDDEN');
      expect(await findPeopleAction({ q: 'Gate' })).toMatchObject({ ok: true });
    });

    it('DYN-18 a supervisor of one site gets that site in the week list and the lookup, never the other site', async () => {
      as(supervisor);
      const mine = await getWeek(siteA, W);
      expect(mine.status).toBe(200);
      expect(mine.body.data!.sites.map((site) => site.id)).toEqual([siteA]);
      expect(mine.body.data!.rows.map((row) => row.personId).sort()).toEqual([ids.a1, ids.a2].sort());

      // Asking for the other site by id answers with the supervisor's own site, not the other one.
      const asked = await getWeek(siteB, W);
      expect(asked.status).toBe(200);
      expect(asked.body.data!.site?.id).toBe(siteA);
      expect(asked.body.data!.rows.map((row) => row.personId)).not.toContain(ids.b1);
      expect(JSON.stringify(asked.body)).not.toContain(numbers.b1);

      const found = await findPeopleAction({ q: 'Gate' });
      if (!found.ok) throw new Error(found.error.message);
      expect(found.data.map((hit) => hit.id).sort()).toEqual([ids.a1, ids.a2, ids.leadPerson].sort());

      // A person of the other site reads as missing, and the refused change leaves the row alone.
      const refused = await updatePersonAction(renameInput(ids.b1));
      expect(refused).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
      expect(await firstNameOf(org, ids.b1)).toBe('Gatebea');
    });

    it('DYN-18 a lead gets only their own crew, read only', async () => {
      as(lead);
      const week = await getWeek(siteA, W);
      expect(week.status).toBe(200);
      expect(week.body.data!.rows.map((row) => row.personId)).toEqual([ids.a1]);
      expect(week.body.data!.readOnly).toBe(true);
      expect(week.body.data!.can).toEqual({ approve: false, reopen: false, fix: false, export: false });
      const otherSiteWeek = await getWeek(siteB, W);
      expect(otherSiteWeek.status).toBe(200);
      expect(otherSiteWeek.body.data!.rows).toEqual([]);

      const found = await findPeopleAction({ q: 'Gate' });
      if (!found.ok) throw new Error(found.error.message);
      expect(found.data.map((hit) => hit.id)).toEqual([ids.a1]);
    });

    it('DYN-18 an owner gets every site, and no workspace gets another workspace rows', async () => {
      as(owner);
      const atA = await getWeek(siteA, W);
      const atB = await getWeek(siteB, W);
      expect(atA.body.data!.rows.map((row) => row.personId).sort()).toEqual([ids.a1, ids.a2].sort());
      expect(atB.body.data!.site?.id).toBe(siteB);
      expect(atB.body.data!.rows.map((row) => row.personId)).toEqual([ids.b1]);
      const found = await findPeopleAction({ q: 'Gate' });
      if (!found.ok) throw new Error(found.error.message);
      expect(found.data.map((hit) => hit.id).sort()).toEqual([ids.a1, ids.a2, ids.b1, ids.leadPerson].sort());

      // The other workspace's site and person, asked for by id.
      const foreignSite = await getWeek(otherSite, W);
      expect(foreignSite.status).toBe(200);
      expect(foreignSite.body.data!.site?.id).toBe(siteA);
      expect(await updatePersonAction(renameInput(ids.otherPerson))).toMatchObject({
        ok: false,
        error: { code: 'NOT_FOUND' },
      });
      expect(await firstNameOf(other, ids.otherPerson)).toBe('Gateolga');

      // And the other way round: the other workspace's owner finds only their own person.
      as(stranger);
      const theirs = await findPeopleAction({ q: 'Gate' });
      if (!theirs.ok) throw new Error(theirs.error.message);
      expect(theirs.data.map((hit) => hit.id)).toEqual([ids.otherPerson]);
      const theirWeek = await getWeek(siteA, W);
      expect(theirWeek.status).toBe(200);
      expect(theirWeek.body.data!.site?.id).toBe(otherSite);
      expect(theirWeek.body.data!.rows).toEqual([]);
    });
  });

  describe('DYN-21: the hours workflow refuses a step it should not take', () => {
    it('DYN-21 a lead, a viewer and a person with no role cannot approve a week', async () => {
      const input = await approveInput(siteA, W);
      for (const person of [lead, viewer, noRole]) {
        as(person);
        expect(await approveWeekAction(input)).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
      }
      expect(await approvalOf(siteA, W)).toBeNull();
    });

    it('DYN-21 a supervisor cannot approve a week of a site that is not theirs', async () => {
      const input = await approveInput(siteB, W2);
      as(supervisor);
      expect(await approveWeekAction(input)).toMatchObject({
        ok: false,
        error: { code: 'FORBIDDEN', message: 'You can approve weeks only for your own sites.' },
      });
      expect(await approvalOf(siteB, W2)).toBeNull();
    });

    it('DYN-21 on a view only plan approving is refused and the week stays open, while the reads still work', async () => {
      const input = await approveInput(siteA, W);
      as(owner);
      await onPlan('view_only', async () => {
        expect(await approveWeekAction(input)).toMatchObject({
          ok: false,
          error: { code: 'plan.read_only' },
        });
        expect(await approvalOf(siteA, W)).toBeNull();

        const week = await getWeek(siteA, W);
        expect(week.status).toBe(200);
        expect(week.body.data!.state).toBe('ready');
        expect(week.body.data!.approval).toBeNull();
        // The export preview and the people lookup are marked as reads.
        expect(await previewExportAction(exportInput(siteB, W))).toMatchObject({
          ok: true,
          data: { rowCount: 1, people: 1 },
        });
        expect(await findPeopleAction({ q: 'Gate' })).toMatchObject({ ok: true });
      });
    });

    it('DYN-21 on a view only plan time, people and schedule writes are refused and change nothing', async () => {
      as(owner);
      const before = {
        punches: await count('punches'),
        edits: await count('punch_edits'),
        exports: await count('payroll_exports'),
        people: await count('people'),
        shifts: await count('shifts'),
      };
      await onPlan('view_only', async () => {
        const readOnly = { ok: false, error: { code: 'plan.read_only' } };
        expect(await editPunchAction(addPunchInput(ids.a1, W2))).toMatchObject(readOnly);
        expect(await createExportAction(exportInput(siteB, W))).toMatchObject(readOnly);
        expect(await reopenWeekAction({ siteId: siteB, weekStart: W, reason: 'Wrong hours' })).toMatchObject(
          readOnly,
        );
        expect(
          await createPersonAction({
            person: {
              firstName: 'Gatenew',
              lastName: 'Hire',
              kind: 'employee',
              status: 'active',
              language: 'en',
              homeSiteId: siteA,
            },
          }),
        ).toMatchObject(readOnly);
        expect(await updatePersonAction(renameInput(ids.a2))).toMatchObject(readOnly);
        expect(
          await createShiftAction({
            siteId: siteA,
            workDate: addDays(today, 7),
            startTime: '08:00',
            endTime: '16:00',
            headcount: 1,
          }),
        ).toMatchObject(readOnly);
      });
      expect({
        punches: await count('punches'),
        edits: await count('punch_edits'),
        exports: await count('payroll_exports'),
        people: await count('people'),
        shifts: await count('shifts'),
      }).toEqual(before);
      expect(await firstNameOf(org, ids.a2)).toBe('Gatealdo');
      expect((await approvalOf(siteB, W))?.status).toBe('approved');
    });

    it('DYN-21 when Crew is not in the plan the step and the read are both refused', async () => {
      const input = await approveInput(siteA, W);
      as(owner);
      await onPlan('missing', async () => {
        expect(await approveWeekAction(input)).toMatchObject({ ok: false, error: { code: 'NOT_ENTITLED' } });
        expect(await previewExportAction(exportInput(siteB, W))).toMatchObject({
          ok: false,
          error: { code: 'NOT_ENTITLED' },
        });
        const week = await getWeek(siteA, W);
        expect(week.status).toBe(402);
        expect(week.body.error?.code).toBe('NOT_ENTITLED');
      });
      expect(await approvalOf(siteA, W)).toBeNull();
    });

    it('DYN-21 a supervisor approves their own week on a paid plan, and a second approval is refused', async () => {
      const input = await approveInput(siteA, W);
      as(supervisor);
      await onPlan('full', async () => {
        expect(await approveWeekAction(input)).toMatchObject({
          ok: true,
          data: { people: 2, approveCount: 1 },
        });
      });
      expect(await approvalOf(siteA, W)).toEqual({ status: 'approved', approve_count: 1 });

      expect(await approveWeekAction(input)).toMatchObject({
        ok: false,
        error: { code: 'CONFLICT', message: 'This week is already approved.' },
      });
      as(owner);
      expect(await approveWeekAction(input)).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
      expect(await approvalOf(siteA, W)).toEqual({ status: 'approved', approve_count: 1 });
    });

    it('DYN-21 a punch of an approved week cannot be fixed, while an open week takes the fix', async () => {
      const before = { punches: await count('punches'), edits: await count('punch_edits') };
      as(owner);
      expect(await editPunchAction(addPunchInput(ids.a1, W))).toMatchObject({
        ok: false,
        error: { code: 'CONFLICT' },
      });
      expect({ punches: await count('punches'), edits: await count('punch_edits') }).toEqual(before);

      // A lead has no right to fix a punch at all.
      as(lead);
      expect(await editPunchAction(addPunchInput(ids.a1, W2))).toMatchObject({
        ok: false,
        error: { code: 'FORBIDDEN' },
      });
      expect({ punches: await count('punches'), edits: await count('punch_edits') }).toEqual(before);

      // The same fix on the week that is still open goes through, so the refusal above is the lock.
      as(owner);
      expect(await editPunchAction(addPunchInput(ids.a2, W2))).toMatchObject({ ok: true });
      expect(await count('punch_edits')).toBe(before.edits + 1);
    });

    it('DYN-21 a week that is not approved cannot go to payroll, and a supervisor cannot send one', async () => {
      as(payroll);
      const open = await createExportAction(exportInput(siteB, W2));
      expect(open).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
      if (open.ok) throw new Error('expected a refusal');
      expect(open.error.message).toContain('is not approved yet');
      expect(await previewExportAction(exportInput(siteB, W2))).toMatchObject({
        ok: false,
        error: { code: 'VALIDATION' },
      });

      as(supervisor);
      expect(await createExportAction(exportInput(siteA, W))).toMatchObject({
        ok: false,
        error: { code: 'FORBIDDEN' },
      });
      expect(await previewExportAction(exportInput(siteA, W))).toMatchObject({
        ok: false,
        error: { code: 'FORBIDDEN' },
      });
      expect(await count('payroll_exports')).toBe(0);
    });

    it('DYN-21 reopening is for payroll and up, and only for an approved week', async () => {
      as(supervisor);
      expect(await reopenWeekAction({ siteId: siteA, weekStart: W, reason: 'Wrong hours' })).toMatchObject({
        ok: false,
        error: { code: 'FORBIDDEN' },
      });
      expect(await approvalOf(siteA, W)).toEqual({ status: 'approved', approve_count: 1 });

      as(payroll);
      expect(await reopenWeekAction({ siteId: siteA, weekStart: W2, reason: 'Wrong hours' })).toMatchObject({
        ok: false,
        error: { code: 'CONFLICT', message: 'This week is not approved, so there is nothing to reopen.' },
      });
      expect(await approvalOf(siteA, W2)).toBeNull();

      // Payroll reopens the approved week, and the supervisor approves it again.
      expect(await reopenWeekAction({ siteId: siteA, weekStart: W, reason: 'Wrong hours' })).toMatchObject({
        ok: true,
      });
      expect(await approvalOf(siteA, W)).toEqual({ status: 'reopened', approve_count: 1 });
      const input = await approveInput(siteA, W);
      as(supervisor);
      expect(await approveWeekAction(input)).toMatchObject({ ok: true, data: { approveCount: 2 } });
      expect(await approvalOf(siteA, W)).toEqual({ status: 'approved', approve_count: 2 });
    });
  });

  describe('DYN-23: the export files follow the permission, the row scope and the plan', () => {
    let exportId = '';

    it('DYN-23 the hours and people files are refused without the export permission', async () => {
      for (const person of [lead, viewer, noRole]) {
        as(person);
        expect(await hoursFile()).toMatchObject({ status: 403, code: 'FORBIDDEN', keys: [] });
        expect(await peopleFile()).toMatchObject({ status: 403, code: 'FORBIDDEN', keys: [] });
      }
    });

    it('DYN-23 a supervisor files hold only their site, an owner files hold every site, and never another workspace', async () => {
      as(supervisor);
      const supHours = await hoursFile();
      expect(supHours.status).toBe(200);
      expect(supHours.keys.sort()).toEqual([numbers.a1, numbers.a2]);
      expect(supHours.header.split(',')).not.toContain('pay_type');
      const supPeople = await peopleFile();
      expect(supPeople.status).toBe(200);
      expect(supPeople.keys.sort()).toEqual([numbers.leadPerson, numbers.a1, numbers.a2]);

      as(owner);
      const ownerHours = await hoursFile();
      expect(ownerHours.keys.sort()).toEqual([numbers.a1, numbers.a2, numbers.b1]);
      expect(ownerHours.header.split(',')).toContain('pay_type');
      const ownerPeople = await peopleFile();
      expect(ownerPeople.keys.sort()).toEqual([numbers.leadPerson, numbers.a1, numbers.a2, numbers.b1]);

      as(stranger);
      expect((await hoursFile()).keys).toEqual([]);
      expect((await peopleFile()).keys).toEqual([numbers.other]);
    });

    it('DYN-23 a payroll file needs the payroll export permission and stays in its workspace', async () => {
      as(payroll);
      const made = await createExportAction(exportInput(siteA, W));
      if (!made.ok) throw new Error(made.error.message);
      exportId = made.data.exportId;
      expect(made.data.rowCount).toBe(2);
      const file = await payrollFile(exportId);
      expect(file.status).toBe(200);
      expect(file.keys.sort()).toEqual([numbers.a1, numbers.a2]);

      for (const person of [supervisor, lead, viewer, noRole]) {
        as(person);
        expect(await payrollFile(exportId)).toMatchObject({ status: 403, code: 'FORBIDDEN', keys: [] });
      }
      as(stranger);
      expect(await payrollFile(exportId)).toMatchObject({ status: 404, code: 'NOT_FOUND', keys: [] });
    });

    it('DYN-23 the downloads work on a view only plan, where making a new payroll file is refused', async () => {
      as(payroll);
      await onPlan('view_only', async () => {
        expect((await hoursFile()).keys.sort()).toEqual([numbers.a1, numbers.a2, numbers.b1]);
        expect((await peopleFile()).status).toBe(200);
        expect((await payrollFile(exportId)).keys.sort()).toEqual([numbers.a1, numbers.a2]);
        expect(await createExportAction(exportInput(siteB, W))).toMatchObject({
          ok: false,
          error: { code: 'plan.read_only' },
        });
        // The plan does not widen anyone's rights: a lead is still refused the file.
        as(lead);
        expect(await hoursFile()).toMatchObject({ status: 403, code: 'FORBIDDEN' });
      });
      expect(await count('payroll_exports')).toBe(1);
    });

    it('DYN-23 the downloads are locked when Crew is not in the plan', async () => {
      as(owner);
      await onPlan('missing', async () => {
        expect(await hoursFile()).toMatchObject({ status: 402, code: 'NOT_ENTITLED', keys: [] });
        expect(await peopleFile()).toMatchObject({ status: 402, code: 'NOT_ENTITLED', keys: [] });
        expect(await payrollFile(exportId)).toMatchObject({ status: 402, code: 'NOT_ENTITLED', keys: [] });
      });
      // Back on a paid plan the same reader gets the files again.
      await onPlan('full', async () => {
        expect((await hoursFile()).status).toBe(200);
        expect((await payrollFile(exportId)).status).toBe(200);
      });
    });
  });
});
