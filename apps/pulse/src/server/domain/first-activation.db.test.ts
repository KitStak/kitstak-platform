/**
 * First activation (LIFE-01): an organization that already exists gets Pulse later and a person
 * opens it for the first time. Pulse makes no row when the plan changes. `loadSettings`
 * (settings.ts) makes the settings row on the first read and, for the request that won the insert,
 * the default site, the General job type and the twelve system alert rules.
 * Throwaway orgs on the real database; the session of the route and action wrappers is stubbed to
 * one of their people.
 *
 * Proves:
 *   - an org has no `pulse` row before the first open, and the reads of the shell and of Home make
 *     the defaults once and nothing else;
 *   - several first requests at once still make one set;
 *   - the first screens answer empty lists for the lowest role that can open Pulse, and a person
 *     with no Pulse role is refused before anything is made;
 *   - the first client and the first job land on the default site and the General job type;
 *   - view only still makes the defaults on a read (they are system rows) and refuses the first
 *     change; an org without Pulse in its plan is refused and gets nothing.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PulseContext } from '@/server/session';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { isDomainError } from '@/server/errors';
import type { DomainContext } from './_shared';

const session = vi.hoisted(() => ({ current: null as unknown }));
const gate = vi.hoisted(() => ({ access: 'full' }));

vi.mock('@/server/session', async (original) => ({
  ...(await original<object>()),
  requireActionContext: async () => session.current,
  getApiContext: async () => session.current,
  auditDenied: async () => undefined,
}));
vi.mock('@/server/entitlements', async (original) => ({
  ...(await original<object>()),
  orgPulseAccess: async () => gate.access,
}));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));

const ready = await databaseReady();

/** What `loadSettings` makes for an org, and nothing else. */
const DEFAULTS = { alert_rules: 12, job_types: 1, settings: 1, sites: 1 };
const RANGE = { from: '2026-03-01', to: '2026-03-31' };
const APP = 'https://pulse.kitstak.test';

describe.skipIf(!ready)('the first open of Pulse by an org that already exists', () => {
  const orgs: TestOrg[] = [];
  let domain: typeof import('./test-exports');
  let catalogActions: typeof import('@/server/actions/catalog');
  let jobActions: typeof import('@/server/actions/jobs');
  let settingsRoute: typeof import('@/app/api/v1/settings/route');
  let sitesRoute: typeof import('@/app/api/v1/sites/route');

  async function freshOrg(): Promise<TestOrg> {
    const org = await createTestOrg('pulse-first-open');
    orgs.push(org);
    return org;
  }

  /** Signs a person in for the route and action wrappers, the way the session cookie would. */
  function signIn(org: TestOrg, person: DomainContext): void {
    const summary = {
      id: org.orgId,
      name: `Test ${org.slug}`,
      slug: org.slug,
      logo: null,
      role: person.orgRole,
      roleString: person.orgRole,
    };
    session.current = {
      session: null,
      user: { id: person.userId, name: person.userName, email: 'first@pulse-test.example', image: null },
      org: summary,
      orgRole: person.orgRole,
      orgs: [summary],
    } as unknown as PulseContext;
  }

  /**
   * How many rows of each `pulse` table belong to the org, for the tables that have any. The
   * table names are read and quoted by the database itself (`format('%I')`), never built here.
   */
  async function pulseRows(org: TestOrg): Promise<Record<string, number>> {
    const found = await org.query<{ table_name: string; n: number }>(
      `select c.table_name::text as table_name,
              (xpath('/row/n/text()', query_to_xml(
                 format('select count(*) as n from %I.%I where org_id = %L::uuid', c.table_schema, c.table_name, $1::text),
                 false, true, '')))[1]::text::int as n
         from information_schema.columns c
         join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
        where c.table_schema = 'pulse' and c.column_name = 'org_id' and t.table_type = 'BASE TABLE'
        order by c.table_name`,
      [org.orgId],
    );
    return Object.fromEntries(found.filter((row) => row.n > 0).map((row) => [row.table_name, row.n]));
  }

  /** Gives a person a Pulse role before anyone has opened Pulse (setup only, no domain call). */
  async function giveRole(org: TestOrg, person: DomainContext, role: string): Promise<void> {
    await org.query('insert into pulse.member_roles (org_id, user_id, role) values ($1, $2, $3)', [
      org.orgId,
      person.userId,
      role,
    ]);
  }

  async function refusal(run: () => Promise<unknown>): Promise<string> {
    try {
      await run();
    } catch (error) {
      return isDomainError(error) ? error.code : `not a domain error: ${String(error)}`;
    }
    return 'no error';
  }

  const get = (path: string) => new Request(`${APP}${path}`);
  const route = { params: Promise.resolve({}) };

  beforeAll(async () => {
    domain = await import('./test-exports');
    catalogActions = await import('@/server/actions/catalog');
    jobActions = await import('@/server/actions/jobs');
    settingsRoute = await import('@/app/api/v1/settings/route');
    sitesRoute = await import('@/app/api/v1/sites/route');
  }, 60_000);

  afterAll(async () => {
    for (const org of orgs) await org.destroy();
  }, 60_000);

  it('has no Pulse row before anyone opens the app', async () => {
    const org = await freshOrg();
    await org.member('owner');
    expect(await pulseRows(org)).toEqual({});
  });

  it('makes nothing while the shell works out who the person is', async () => {
    const org = await freshOrg();
    const owner = await org.member('owner');
    const access = await domain.pulseAccessFor(owner);
    expect(access).toMatchObject({ role: 'owner', source: 'org', seesMoney: true });
    expect(await domain.getBadges(owner)).toMatchObject({ jobsAtRisk: 0, openAlerts: 0 });
    expect((await domain.listOrgPeople(owner)).map((person) => person.id)).toEqual([owner.userId]);
    expect(await pulseRows(org)).toEqual({});
  });

  it('makes the settings row, the default site, the General job type and twelve system rules on the first Home read', async () => {
    const org = await freshOrg();
    const owner = await org.member('owner');
    // What Home reads, in its order (features/home/home-page.tsx).
    const [settings, sites] = await Promise.all([domain.getSettings(owner), domain.listSites(owner)]);
    expect(settings).toMatchObject({ defaultMemberRole: 'none', onboarding: {}, sampleLoadedAt: null });
    expect(sites).toHaveLength(1);
    expect(sites[0]).toMatchObject({ code: 'MAIN', name: 'Main site', isDefault: true });
    expect(sites[0]!.timezone).toBe(settings.timezone);
    const [summary, trend, attention] = await Promise.all([
      domain.getSummary(owner, RANGE),
      domain.getProfit(owner, 'month', RANGE),
      domain.listJobsNeedingAttention(owner, 5),
    ]);
    expect(summary.moneyHidden).toBe(false);
    expect(trend.rows).toEqual([]);
    expect(attention).toEqual([]);
    expect(await pulseRows(org)).toEqual(DEFAULTS);

    const types = await domain.listJobTypes(owner);
    expect(types.map((type) => [type.code, type.name])).toEqual([['GENERAL', 'General']]);
    const rules = await domain.listAlertRules(owner);
    expect(rules.map((rule) => rule.kind).sort()).toEqual(
      domain.SYSTEM_ALERT_RULES.map((rule) => rule.kind).sort(),
    );
    expect(rules.every((rule) => rule.isSystem)).toBe(true);
    // Opening it again, and every other screen, adds nothing.
    await domain.getOnboardingState(owner);
    await domain.getSettings(owner);
    expect(await pulseRows(org)).toEqual(DEFAULTS);
  });

  it('makes the defaults once when several first requests arrive at once', async () => {
    const org = await freshOrg();
    const owner = await org.member('owner');
    const admin = await org.member('admin');
    signIn(org, owner);
    const answers = await Promise.all([
      domain.getSettings(owner),
      domain.listSites(owner),
      domain.listJobTypes(admin),
      domain.listAlertRules(admin),
      domain.getOnboardingState(owner),
      domain.loadSettings(org.orgId),
      settingsRoute.GET(get('/api/v1/settings'), route),
      sitesRoute.GET(get('/api/v1/sites'), route),
    ]);
    expect(answers[1]).toHaveLength(1);
    expect(answers[2]).toHaveLength(1);
    expect(answers[3]).toHaveLength(12);
    expect([answers[6].status, answers[7].status]).toEqual([200, 200]);
    expect(await pulseRows(org)).toEqual(DEFAULTS);
  });

  it('answers empty first screens to a viewer who is the first person in', async () => {
    const org = await freshOrg();
    const viewer = await org.member('member', 'Vera Viewer');
    await giveRole(org, viewer, 'viewer');
    expect(await pulseRows(org)).toEqual({ member_roles: 1 });
    expect(await domain.pulseAccessFor(viewer)).toMatchObject({ role: 'viewer', seesMoney: false });

    const [settings, sites] = await Promise.all([domain.getSettings(viewer), domain.listSites(viewer)]);
    expect(settings).toMatchObject({ moneyHidden: true, defaultTargetMarginBp: null });
    expect(sites.map((site) => site.name)).toEqual(['Main site']);
    expect((await domain.getSummary(viewer, RANGE)).moneyHidden).toBe(true);
    expect((await domain.getProfit(viewer, 'month', RANGE)).rows).toEqual([]);
    expect(await domain.listJobsNeedingAttention(viewer, 5)).toEqual([]);
    expect(await domain.listJobs(viewer)).toEqual([]);
    expect(await domain.listClients(viewer)).toEqual([]);
    expect(await domain.listAlerts(viewer)).toEqual([]);
    expect(await domain.getBadges(viewer)).toMatchObject({ jobsAtRisk: 0, openAlerts: 0 });
    expect(await pulseRows(org)).toEqual({ ...DEFAULTS, member_roles: 1 });
    // A viewer reads and changes nothing.
    expect(await refusal(() => domain.createClient(viewer, { name: 'Not allowed' }))).toBe('FORBIDDEN');
  });

  it('refuses a member with no Pulse role before anything is made', async () => {
    const org = await freshOrg();
    const member = await org.member('member');
    expect(await domain.pulseAccessFor(member)).toMatchObject({ role: 'none', source: 'org' });
    expect(await refusal(() => domain.getSettings(member))).toBe('FORBIDDEN');
    expect(await refusal(() => domain.listSites(member))).toBe('FORBIDDEN');
    expect(await refusal(() => domain.listJobs(member))).toBe('FORBIDDEN');
    signIn(org, member);
    const response = await settingsRoute.GET(get('/api/v1/settings'), route);
    expect(response.status).toBe(403);
    expect(await domain.getBadges(member)).toEqual({ jobsAtRisk: 0, openAlerts: 0, unreadNotifications: 0 });
    expect(await pulseRows(org)).toEqual({});
  });

  it('lets the owner make the first client and the first job on the defaults', async () => {
    const org = await freshOrg();
    const owner = await org.member('owner');
    signIn(org, owner);
    gate.access = 'full';
    // The first thing this org ever does in Pulse is a change, with no read before it.
    const client = await catalogActions.createClientAction({ name: 'Acme Foods' });
    expect(client).toMatchObject({ ok: true });
    if (!client.ok) return;
    const job = await jobActions.createJobAction({ name: 'First job', clientId: client.data.id });
    expect(job).toMatchObject({
      ok: true,
      data: { siteName: 'Main site', jobTypeName: 'General', clientId: client.data.id },
    });
    if (!job.ok) return;
    expect(job.data.number).toMatch(/^J-\d+$/);
    const rows = await pulseRows(org);
    expect(rows).toMatchObject({ ...DEFAULTS, clients: 1, jobs: 1 });
    expect((await domain.listJobs(owner)).map((item) => item.id)).toEqual([job.data.id]);
  });

  it('makes the defaults on a first read in view only, and refuses the first change', async () => {
    const org = await freshOrg();
    const owner = await org.member('owner');
    signIn(org, owner);
    gate.access = 'read_only';
    try {
      const response = await settingsRoute.GET(get('/api/v1/settings'), route);
      expect(response.status).toBe(200);
      expect(await pulseRows(org)).toEqual(DEFAULTS);
      const refused = await catalogActions.createClientAction({ name: 'Not in view only' });
      expect(refused).toMatchObject({ ok: false, error: { code: 'plan.read_only' } });
      expect(await pulseRows(org)).toEqual(DEFAULTS);
    } finally {
      gate.access = 'full';
    }
  });

  it('refuses a first change in view only without making the defaults', async () => {
    const org = await freshOrg();
    const owner = await org.member('owner');
    signIn(org, owner);
    gate.access = 'read_only';
    try {
      const refused = await catalogActions.createClientAction({ name: 'Not in view only' });
      expect(refused).toMatchObject({ ok: false, error: { code: 'plan.read_only' } });
      expect(await pulseRows(org)).toEqual({});
    } finally {
      gate.access = 'full';
    }
  });

  it('makes nothing for an org that does not have Pulse in its plan', async () => {
    const org = await freshOrg();
    const owner = await org.member('owner');
    signIn(org, owner);
    gate.access = 'locked';
    try {
      const response = await settingsRoute.GET(get('/api/v1/settings'), route);
      expect(response.status).toBe(402);
      expect(await response.json()).toMatchObject({ error: { code: 'NOT_ENTITLED' } });
      const refused = await catalogActions.createClientAction({ name: 'Locked' });
      expect(refused).toMatchObject({ ok: false, error: { code: 'NOT_ENTITLED' } });
      expect(await pulseRows(org)).toEqual({});
    } finally {
      gate.access = 'full';
    }
  });
});
