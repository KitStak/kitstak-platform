/**
 * The agent endpoint against the live database with the database guard on (docs/integration/
 * AGENT_WRITE_API.md section 6), in throwaway orgs: every allowlisted write as a dry run (leaves
 * nothing) and then for real (changes something, one event row), scope and role, other orgs, and what
 * a token may not do.
 */
import { createApiToken, revokeApiToken } from '@kitstak/db/api-tokens';
import { clearEntitlementsCache } from '@kitstak/entitlements';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { DomainContext } from '@/server/domain/_shared';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

const revalidate = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock('next/cache', () => revalidate);
// Tokens never use the sign in library, and it is slow to load here.
vi.mock('@/server/auth', () => ({
  auth: { api: { getSession: () => Promise.reject(new Error('a token request must not read a session')) } },
}));
const eventLog = vi.hoisted(() => ({ broken: false }));
vi.mock('@kitstak/db/api-token-write', async (original) => {
  const real = await original<typeof import('@kitstak/db/api-token-write')>();
  return {
    ...real,
    recordTokenWrite: async (...args: Parameters<typeof real.recordTokenWrite>) => {
      if (eventLog.broken) throw new Error('event log is down');
      return real.recordTokenWrite(...args);
    },
  };
});

const ready = await databaseReady();

interface Reply {
  readonly status: number;
  readonly data: any; // eslint-disable-line @typescript-eslint/no-explicit-any -- JSON of many actions
  readonly meta?: { readonly dryRun?: boolean };
  readonly error?: {
    readonly code: string;
    readonly message: string;
    readonly fields?: Record<string, string>;
  };
  readonly retryAfter: string | null;
}

type Input = Record<string, unknown>;

/** A Monday well ahead, so shifts on it are in the future. */
const WEEK = (() => {
  const day = new Date(Date.now() + 30 * 86_400_000);
  return new Date(day.getTime() - ((day.getUTCDay() + 6) % 7) * 86_400_000).toISOString().slice(0, 10);
})();
const nextWeek = new Date(Date.parse(WEEK) + 7 * 86_400_000).toISOString().slice(0, 10);
/**
 * Sam's wage (2345 cents) as a value of its own. A plain substring check also matched random ids
 * such as b2234539-..., so hex digits and dashes on either side do not count.
 */
const WAGE_CENTS = /(?<![0-9a-f-])2345(?![0-9a-f-])/;

// The writes below touch at most two records apiece. Only their UUIDs and
// counts belong in the log. A substring scan mistakes random UUIDs for input.
const writeTarget = z.strictObject({
  ids: z.array(z.uuid()).max(2),
  count: z.int().min(0).max(2),
  siteId: z.uuid().optional(),
  areaId: z.uuid().optional(),
  vendorId: z.uuid().optional(),
  classId: z.uuid().optional(),
  personId: z.uuid().optional(),
  templateId: z.uuid().optional(),
  shiftId: z.uuid().optional(),
  batchId: z.uuid().optional(),
});

it('allows employee number digits inside UUIDs but rejects private values in write targets', () => {
  const areaId = '20017daf-6d63-450d-a411-18e8d8009a06';
  const target = { ids: [areaId], count: 1, areaId };
  expect(writeTarget.safeParse(target).success).toBe(true);
  for (const leak of [
    { ids: ['2001'] },
    { areaId: 'employee 2001' },
    { count: 2001 },
    { employeeNumber: '2001' },
    { notes: { name: 'Maria Lopez', email: 'maria@example.com' } },
  ])
    expect(writeTarget.safeParse({ ...target, ...leak }).success).toBe(false);
});

describe.skipIf(!ready)('agent endpoint (database)', () => {
  let org: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;
  let endpoint: typeof import('./endpoint');
  let allowlist: typeof import('./actions');
  let database: typeof import('@/server/db');
  let scope: typeof import('@/server/db/scope');
  const tokens: Record<string, { token: string; id: string }> = {};
  const ids: Record<string, string> = {};

  async function makeToken(key: string, who: DomainContext, scopes: string[]): Promise<void> {
    const made = await scope.asSystem('test: make a token', () =>
      createApiToken(database.db, { orgId: who.orgId, userId: who.userId, name: key, scopes, days: 7 }),
    );
    tokens[key] = { token: made.token, id: made.record.id };
  }

  async function call(
    key: string,
    action: string,
    input: unknown = {},
    options: { dry?: boolean } = {},
  ): Promise<Reply> {
    const request = new Request(`http://localhost:3800/api/v1/agent/${action}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${tokens[key]?.token ?? key}`,
        'x-forwarded-for': '203.0.113.9',
        ...(options.dry ? { 'x-kitstak-dry-run': '1' } : {}),
      },
      body: typeof input === 'string' ? input : JSON.stringify(input),
    });
    const { POST } = await import('@/app/api/v1/agent/[action]/route');
    const response = await POST(request, { params: Promise.resolve({ action }) });
    return {
      status: response.status,
      retryAfter: response.headers.get('retry-after'),
      ...((await response.json()) as Omit<Reply, 'status' | 'retryAfter'>),
    };
  }

  async function save(action: string, input: unknown): Promise<Reply['data']> {
    const reply = await call('write', action, input);
    expect(reply.status, `${action}: ${JSON.stringify(reply.error)}`).toBe(200);
    return reply.data;
  }

  const events = (key: string) =>
    org.query<{
      action: string;
      ok: boolean;
      dry_run: boolean;
      error_code: string | null;
      target: Record<string, unknown>;
    }>(
      'select action, ok, dry_run, error_code, target from core.api_token_events where token_id = $1 order by at, id',
      [tokens[key]!.id],
    );

  /** Row count and fingerprint of every workspace table a write could touch. */
  let tables: string[] = [];
  async function snapshot(): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const table of tables) {
      const [row] = await org.query<{ print: string }>(
        `select count(*)::text || ':' || coalesce(md5(string_agg(t::text, '|' order by t::text)), '') as print from ${table} t where org_id = $1`,
        [org.orgId],
      );
      out[table] = row!.print;
    }
    return out;
  }

  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    endpoint = await import('./endpoint');
    allowlist = await import('./actions');
    database = await import('@/server/db');
    scope = await import('@/server/db/scope');
    org = await createTestOrg('agent');
    other = await createTestOrg('agent-other');
    owner = await org.member('owner', 'Maya Owner');
    const viewer = await org.member('viewer', 'Vic Viewer');
    const stranger = await other.member('owner', 'Other Owner');
    tables = (
      await org.query<{ name: string }>(
        `select table_schema || '.' || table_name as name from information_schema.columns
         where column_name = 'org_id' and (table_schema in ('crew', 'pulse', 'ledger') or (table_schema = 'core' and table_name = 'vendors'))
           and (table_schema, table_name) in (select schemaname, tablename from pg_tables)
         order by 1`,
      )
    ).map((row) => row.name);
    await makeToken('write', owner, ['crew:write']);
    await makeToken('read', owner, ['crew:read']);
    await makeToken('viewer', viewer, ['crew:write']);
    await makeToken('crm', owner, ['crm:write', 'projects:write', 'pulse:write', 'ledger:write']);
    await makeToken('stranger', stranger, ['crew:write']);
    const { ensureSetup } = await import('@/server/domain/settings');
    const { createPerson } = await import('@/server/domain/people');
    ids.main = (await ensureSetup(org.orgId, { timezone: 'America/New_York' })).defaultSite.id;
    await ensureSetup(other.orgId, { timezone: 'America/New_York' });
    ids.theirPerson = (
      await createPerson(stranger, { number: '1', firstName: 'Their', lastName: 'Person' })
    ).id;
    // Someone with everything a token must not read.
    ids.secret = (
      await createPerson(
        owner,
        {
          number: '900',
          firstName: 'Sam',
          lastName: 'Secret',
          email: 'sam.secret@example.com',
          phone: '555-0199',
          notes: 'Likes mornings',
          badge: 'BADGE-77',
          userId: owner.userId,
        },
        {
          private: {
            emergencyName: 'Ana Emergency',
            emergencyPhone: '555-0177',
            privateNotes: 'Private words',
          },
          pay: { payType: 'hourly', wageCents: 2345 },
        },
      )
    ).id;
  }, 120_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await org?.destroy();
    await other?.destroy();
  }, 120_000);

  it('runs every write as a dry run that leaves nothing, then for real with one event each', async () => {
    /** In order: each input may use what the ones before it made. `keep` remembers ids from the real answer. */
    const person = (number: string, firstName: string, more: Input = {}) => ({
      person: {
        number,
        firstName,
        lastName: 'Lopez',
        kind: 'employee',
        status: 'active',
        language: 'en',
        ...more,
      },
    });
    const steps: {
      action: string;
      input: () => Input | Promise<Input>;
      keep?: (data: Reply['data']) => void;
    }[] = [
      {
        action: 'sites.create',
        input: () => ({ code: 'KS2', name: 'Second site', timezone: 'America/New_York', weekStart: 1 }),
        keep: (data) => (ids.site = data.id),
      },
      {
        action: 'sites.update',
        input: () => ({ siteId: ids.site, version: 1, patch: { name: 'Site two' } }),
      },
      {
        action: 'areas.create',
        input: () => ({ siteId: ids.site, code: 'KIT1', name: 'Kitting' }),
        keep: (data) => (ids.area = data.id),
      },
      { action: 'areas.update', input: () => ({ areaId: ids.area, patch: { name: 'Kitting line 1' } }) },
      {
        action: 'labor_classes.create',
        input: () => ({ code: 'PACK', name: 'Packer', kind: 'temp_agency' }),
        keep: (data) => (ids.class = data.id),
      },
      { action: 'labor_classes.update', input: () => ({ classId: ids.class, patch: { name: 'Packers' } }) },
      {
        action: 'agencies.create',
        input: () => ({
          name: 'Brightway Staffing',
          email: 'desk@brightway.example',
          notes: 'Call on Monday',
        }),
        keep: (data) => (ids.agency = data.id),
      },
      { action: 'agencies.update', input: () => ({ vendorId: ids.agency, patch: { phone: '555-0100' } }) },
      {
        action: 'people.create',
        input: () =>
          person('1001', 'Maria', {
            homeSiteId: ids.site,
            usualAreaId: ids.area,
            email: 'maria@example.com',
            phone: '555-0101',
            startDate: '2026-11-03',
          }),
        keep: (data) => (ids.maria = data.id),
      },
      {
        action: 'people.create_many',
        input: () => ({
          people: [
            person('1002', 'Luis', { homeSiteId: ids.site }),
            {
              person: {
                firstName: 'Tia',
                lastName: 'Temp',
                kind: 'temp',
                status: 'active',
                language: 'es',
                homeSiteId: ids.site,
                laborClassId: ids.class,
                agencyVendorId: ids.agency,
              },
            },
          ],
        }),
        keep: (data) => ([ids.luis, ids.tia] = data.map((row: { id: string }) => row.id)),
      },
      {
        action: 'people.update',
        input: () => ({
          personId: ids.maria,
          version: 1,
          patch: { preferredName: 'Mari', leadPersonId: ids.luis },
        }),
      },
      {
        action: 'people.update_many',
        input: () => ({
          people: [
            { personId: ids.luis, version: 1, patch: { usualAreaId: ids.area } },
            { personId: ids.tia, version: 1, patch: { agencyRef: 'BW-1' } },
          ],
        }),
      },
      {
        action: 'templates.create',
        input: () => ({
          siteId: ids.site,
          code: 'FIRST',
          name: 'First shift',
          startTime: '06:00',
          endTime: '14:30',
          unpaidBreakMinutes: 30,
          weekdays: [1, 2, 3, 4, 5],
          defaultHeadcount: 2,
          color: 'blue',
        }),
        keep: (data) => (ids.template = data.id),
      },
      {
        action: 'templates.update',
        input: () => ({ templateId: ids.template, patch: { defaultHeadcount: 3 } }),
      },
      {
        action: 'shifts.add_from_templates',
        input: () => ({ siteId: ids.site, weekStart: WEEK, dates: [WEEK] }),
      },
      {
        action: 'shifts.create',
        input: () => ({
          siteId: ids.site,
          workDate: WEEK,
          startTime: '15:00',
          endTime: '20:00',
          headcount: 2,
          note: 'Truck day',
        }),
        keep: (data) => (ids.shift = data.id),
      },
      { action: 'shifts.update', input: () => ({ shiftId: ids.shift, version: 1, headcount: 4 }) },
      { action: 'shifts.assign', input: () => ({ shiftId: ids.shift, personId: ids.maria }) },
      {
        action: 'shifts.assign_crew',
        input: () => ({
          siteId: ids.site,
          weekStart: WEEK,
          templateId: ids.template,
          personIds: [ids.luis, ids.tia],
        }),
      },
      { action: 'schedule.copy_last_week', input: () => ({ siteId: ids.site, weekStart: nextWeek }) },
      {
        action: 'imports.create',
        input: () => ({
          headers: ['number', 'first', 'last'],
          columns: ['employee_number', 'first_name', 'last_name'],
        }),
        keep: (data) => (ids.batch = data.id),
      },
      {
        action: 'imports.add_rows',
        input: () => ({
          batchId: ids.batch,
          rows: [
            { n: 2, cells: ['2001', 'Ana', 'Ruiz'] },
            { n: 3, cells: ['2002', 'Bo', 'Chen'] },
          ],
        }),
      },
      { action: 'imports.check', input: () => ({ batchId: ids.batch }) },
      { action: 'imports.commit', input: () => ({ batchId: ids.batch }) },
      { action: 'imports.undo', input: () => ({ batchId: ids.batch }) },
      {
        action: 'imports.create',
        input: () => ({ name: 'Second file', headers: ['a', 'b'], columns: ['first_name', 'last_name'] }),
        keep: (data) => (ids.batch2 = data.id),
      },
      { action: 'imports.discard', input: () => ({ batchId: ids.batch2 }) },
    ];

    for (const step of steps) {
      const input = await step.input();
      const before = await snapshot();
      const dry = await call('write', step.action, input, { dry: true });
      expect(dry, `${step.action} dry ${JSON.stringify(dry.error)}`).toMatchObject({
        status: 200,
        meta: { dryRun: true },
      });
      expect(await snapshot(), `${step.action} dry`).toEqual(before);
      const real = await call('write', step.action, input);
      expect(real.status, `${step.action}: ${JSON.stringify(real.error)}`).toBe(200);
      expect(real.meta).toBeUndefined();
      expect(await snapshot(), `${step.action} real`).not.toEqual(before);
      step.keep?.(real.data);
    }

    const logged = await events('write');
    expect(logged.map((event) => [event.action, event.dry_run, event.ok])).toEqual(
      steps.flatMap((step) => [
        [step.action, true, true],
        [step.action, false, true],
      ]),
    );
    for (const event of logged) expect(writeTarget.safeParse(event.target).success, event.action).toBe(true);
    expect(logged.find((event) => event.action === 'people.create' && !event.dry_run)?.target).toMatchObject({
      ids: [ids.maria],
    });
    expect(
      (
        logged.find((event) => event.action === 'people.create_many' && !event.dry_run)?.target
          .ids as string[]
      ).length,
    ).toBe(2);

    const writes = Object.entries(allowlist.AGENT_ACTIONS).flatMap(([name, action]) =>
      action.level === 'write' ? [name] : [],
    );
    expect(writes.filter((name) => !steps.some((step) => step.action === name))).toEqual([]);
    // Nothing was sent to anyone, and no week was published.
    expect(
      await org.query("select 1 from core.notification_items where app = 'crew' and org_id = $1", [
        org.orgId,
      ]),
    ).toEqual([]);
    expect(
      await org.query(
        `select 1 from crew.schedule_weeks where org_id = $1 and (status = 'published' or publish_count > 0)`,
        [org.orgId],
      ),
    ).toEqual([]);
  }, 240_000);

  it('a token write is the person it belongs to in the activity log', async () => {
    const [row] = await org.query<{ actor_id: string; actor_kind: string }>(
      `select actor_id, actor_kind from crew.activity where org_id = $1 and verb = 'person.created' and entity_id = $2`,
      [org.orgId, ids.maria],
    );
    expect(row).toEqual({ actor_id: owner.userId, actor_kind: 'user' });
  });

  it('answers every read with a read token, and logs none of them', async () => {
    const reads: [string, Input][] = [
      ['sites.list', {}],
      ['labor_classes.list', {}],
      ['agencies.list', {}],
      ['people.list', { status: 'all' }],
      ['people.get', { personId: ids.secret }],
      ['templates.list', { siteId: ids.site }],
      ['schedule.week', { siteId: ids.site, week: WEEK }],
      ['imports.template', {}],
      ['imports.get', { batchId: ids.batch }],
      ['imports.rows', { batchId: ids.batch, action: 'all' }],
    ];
    const answers: Record<string, Reply> = {};
    for (const [action, input] of reads) {
      answers[action] = await call('read', action, input);
      expect(answers[action]!.status, `${action} ${JSON.stringify(answers[action]!.error)}`).toBe(200);
    }
    expect(reads.map(([action]) => action).sort()).toEqual(
      Object.entries(allowlist.AGENT_ACTIONS)
        .flatMap(([name, action]) => (action.level === 'read' ? [name] : []))
        .sort(),
    );
    expect(answers['imports.rows']!.data).toMatchObject({ total: 2 });
    const columns = (answers['imports.template']!.data as { key: string }[]).map((column) => column.key);
    expect(columns).toContain('employee_number');
    for (const key of [
      'wage_per_hour',
      'salary_per_year',
      'pay_type',
      'overtime_exempt',
      'emergency_name',
      'emergency_phone',
      'email',
      'phone',
      'badge',
    ])
      expect(columns).not.toContain(key);
    expect(await events('read')).toEqual([]);

    // Nothing private, however much the owner may see on the person page.
    const everything = JSON.stringify(answers);
    expect(everything).toContain('Secret');
    for (const word of [
      'sam.secret',
      '555-0199',
      'Likes mornings',
      'BADGE-77',
      'Ana Emergency',
      '555-0177',
      'Private words',
      'wage',
      'payType',
      'hasPin',
      'hasBadge',
      'pinSet',
      owner.userId,
    ])
      expect(everything, word).not.toContain(word);
    expect(everything).not.toMatch(WAGE_CENTS);
  }, 60_000);

  it('a write answers nothing private either', async () => {
    const [before] = await org.query<{ version: number }>('select version from crew.people where id = $1', [
      ids.secret,
    ]);
    const { data } = await call('write', 'people.update', {
      personId: ids.secret,
      version: before!.version,
      patch: { preferredName: 'Sammy' },
    });
    expect(data).toMatchObject({ preferredName: 'Sammy', version: before!.version + 1 });
    for (const word of ['sam.secret', '555-0199', 'mornings', 'Emergency', owner.userId])
      expect(JSON.stringify(data)).not.toContain(word);
    expect(JSON.stringify(data)).not.toMatch(WAGE_CENTS);
  });

  it('a patch changes only what it names', async () => {
    const row = async () =>
      (
        await org.query(
          `select to_jsonb(p) - 'preferred_name' - 'version' - 'updated_at' as row, version from crew.people p where id = $1`,
          [ids.secret],
        )
      )[0] as { row: unknown; version: number };
    const before = await row();
    await save('people.update', {
      personId: ids.secret,
      version: before.version,
      patch: { preferredName: 'Samuel' },
    });
    expect((await row()).row).toEqual(before.row);
    expect(
      await org.query('select 1 from crew.person_wages where person_id = $1', [ids.secret]),
    ).toHaveLength(1);

    const template = async () =>
      (
        await org.query(
          `select to_jsonb(t) - 'name' - 'updated_at' as row from crew.shift_templates t where id = $1`,
          [ids.template],
        )
      )[0];
    const templateBefore = await template();
    await save('templates.update', { templateId: ids.template, patch: { name: 'Early shift' } });
    expect(await template()).toEqual(templateBefore);

    const vendor = async () =>
      (
        await org.query(
          `select to_jsonb(v) - 'phone' - 'version' - 'updated_at' as row from core.vendors v where id = $1`,
          [ids.agency],
        )
      )[0];
    const vendorBefore = await vendor();
    await save('agencies.update', { vendorId: ids.agency, patch: { phone: null } });
    expect(await vendor()).toEqual(vendorBefore);

    const site = async () =>
      (
        await org.query(
          `select to_jsonb(s) - 'code' - 'version' - 'updated_at' as row from crew.sites s where id = $1`,
          [ids.site],
        )
      )[0];
    const siteBefore = await site();
    await save('sites.update', { siteId: ids.site, version: 2, patch: { code: 'KS3' } });
    expect(await site()).toEqual(siteBefore);
  });

  it('needs the version, and asks before adding a name that is there', async () => {
    expect(
      (
        await call('write', 'people.update', {
          personId: ids.maria,
          version: 1,
          patch: { preferredName: 'X' },
        })
      ).status,
    ).toBe(409);
    const again = {
      person: {
        number: '1009',
        firstName: 'MARIA',
        lastName: 'lopez',
        kind: 'employee',
        status: 'active',
        language: 'en',
      },
    };
    const before = await snapshot();
    expect((await call('write', 'people.create', again)).error?.message).toMatch(/already in Crew/);
    expect(
      (
        await call('write', 'people.create_many', {
          people: [{ person: { ...again.person, firstName: 'New', number: '1010' } }, again],
        })
      ).error?.message,
    ).toMatch(/^Person 2: /);
    // Also two of the same name in one batch.
    const twin = {
      person: { firstName: 'Twin', lastName: 'Same', kind: 'temp', status: 'active', language: 'en' },
    };
    expect((await call('write', 'people.create_many', { people: [twin, twin] })).status).toBe(409);
    expect(await snapshot()).toEqual(before);
    expect((await call('write', 'people.create', { ...again, sameNameOk: true }, { dry: true })).status).toBe(
      200,
    );
  });

  it('describes the token and what it may run', async () => {
    const ask = async (key: string) => {
      const response = await endpoint.describeAgent(
        new Request('http://localhost:3800/api/v1/agent', {
          headers: { authorization: `Bearer ${tokens[key]!.token}` },
        }),
      );
      return { status: response.status, ...((await response.json()) as { data: Record<string, unknown> }) };
    };
    const write = await ask('write');
    expect(write.data).toMatchObject({
      app: 'crew',
      org: { id: org.orgId },
      role: 'owner',
      scopes: ['crew:read', 'crew:write'],
    });
    expect(write.data.actions).toContain('people.create');
    expect((await ask('read')).data.actions).not.toContain('people.create');
    expect((await ask('crm')).status).toBe(403);
    expect(JSON.stringify(write)).not.toContain(tokens.write!.token);
  });

  it('needs the scope and the role, and logs the refusals', async () => {
    const input = { name: 'Nope Staffing' };
    expect((await call('read', 'agencies.create', input)).error?.message).toBe(
      'This token cannot change Crew data.',
    );
    expect((await call('crm', 'agencies.create', input)).status).toBe(403);
    expect((await call('crm', 'people.list')).status).toBe(403);
    expect((await call('viewer', 'agencies.create', input)).status).toBe(403);
    expect((await call('viewer', 'people.list')).status).toBe(403);
    expect(await events('viewer')).toMatchObject([
      { action: 'agencies.create', ok: false, error_code: 'FORBIDDEN', dry_run: false },
    ]);
  });

  it('answers only organizations with Crew in their plan', async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', 'false');
    vi.stubEnv('NODE_ENV', 'production');
    try {
      const locked = await call('write', 'people.list');
      await org.query(
        `insert into core.entitlements (org_id, module, status, source) values ($1, 'crew', 'active', 'manual')`,
        [org.orgId],
      );
      clearEntitlementsCache(org.orgId);
      const open = await call('write', 'people.list');
      expect([locked.status, open.status]).toEqual([402, 200]);
    } finally {
      await org.query(`delete from core.entitlements where org_id = $1 and module = 'crew'`, [org.orgId]);
      clearEntitlementsCache(org.orgId);
      vi.stubEnv('NODE_ENV', 'test');
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    }
  });

  it('never reaches another organization, not even by id', async () => {
    expect((await call('write', 'people.get', { personId: ids.theirPerson })).status).toBe(404);
    expect(
      (
        await call('write', 'people.update', {
          personId: ids.theirPerson,
          version: 1,
          patch: { preferredName: 'Mine' },
        })
      ).status,
    ).toBe(404);
    expect(
      (await call('write', 'shifts.assign', { shiftId: ids.shift, personId: ids.theirPerson })).status,
    ).toBe(404);
    expect(
      (
        await call('write', 'people.update', {
          personId: ids.luis,
          version: 2,
          patch: { leadPersonId: ids.theirPerson },
        })
      ).status,
    ).toBe(422);
    for (const [action, input] of [
      ['people.get', { personId: ids.maria }],
      ['sites.update', { siteId: ids.site, version: 3, patch: { name: 'X' } }],
      ['areas.update', { areaId: ids.area, patch: { name: 'X' } }],
      ['labor_classes.update', { classId: ids.class, patch: { name: 'X' } }],
      ['agencies.update', { vendorId: ids.agency, patch: { name: 'X' } }],
      ['templates.update', { templateId: ids.template, patch: { name: 'X' } }],
      ['shifts.update', { shiftId: ids.shift, version: 2, headcount: 9 }],
      ['imports.get', { batchId: ids.batch }],
    ] as [string, Input][]) {
      expect((await call('stranger', action, input)).status, action).toBe(404);
    }
    // Also a person of the other organization, acting with a token of this one.
    await org.query(
      'insert into core.member (id, organization_id, user_id, role, created_at) values (gen_random_uuid(), $1, $2, $3, now())',
      [other.orgId, owner.userId, 'owner'],
    );
    expect((await call('write', 'people.get', { personId: ids.theirPerson })).status).toBe(404);
    expect(JSON.stringify((await call('write', 'people.list', { status: 'all' })).data)).not.toContain(
      'Their',
    );
  });

  it('refuses pay, private details, badges, logins, defaults, unknown actions and misspelled fields', async () => {
    const before = await snapshot();
    const person = { firstName: 'P', lastName: 'Q', kind: 'temp', status: 'active', language: 'en' };
    const template = {
      siteId: ids.site,
      code: 'T',
      name: 'T',
      startTime: '06:00',
      endTime: '14:00',
      unpaidBreakMinutes: 0,
      weekdays: [1],
      defaultHeadcount: 1,
    };
    const refused: [string, Input, number][] = [
      ['people.create', { person, pay: { wageCents: 1 } }, 403],
      ['people.create', { person, private: {} }, 403],
      ['people.create', { person: { ...person, badge: '1' } }, 403],
      ['people.create', { person: { ...person, notes: 'x' } }, 403],
      ['people.create', { person: { ...person, notifyEmail: false } }, 403],
      ['shifts.assign', { shiftId: ids.shift, personId: ids.luis, overrideReason: 'Because' }, 403],
      [
        'shifts.assign_crew',
        {
          siteId: ids.site,
          weekStart: WEEK,
          templateId: ids.template,
          personIds: [ids.luis],
          overrideReason: 'Because',
        },
        403,
      ],
      ['shifts.create', { siteId: ids.site, workDate: WEEK, startTime: '24:00', endTime: '08:00' }, 422],
      [
        'shifts.create',
        { siteId: ids.site, workDate: '2026-02-30', startTime: '06:00', endTime: '08:00' },
        422,
      ],
      ['schedule.copy_last_week', { siteId: ids.site, weekStart: '2026-13-01' }, 422],
      ['schedule.week', { week: '2026-02-30' }, 422],
      ['shifts.add_from_templates', { siteId: ids.site, weekStart: WEEK, dates: [nextWeek] }, 422],
      [
        'shifts.assign_crew',
        {
          siteId: ids.site,
          weekStart: WEEK,
          templateId: ids.template,
          personIds: [ids.luis],
          dates: [nextWeek],
        },
        422,
      ],
      ['agencies.create', { name: 'Bad Email', email: 'n/a' }, 422],
      ['people.create', { person: { ...person, userId: owner.userId } }, 403],
      ['people.create_many', { people: [{ person }, { person, pay: { payType: 'salary' } }] }, 403],
      ['people.update', { personId: ids.maria, version: 2, patch: { notes: 'x' } }, 422],
      ['people.update', { personId: ids.maria, version: 2, patch: { userId: owner.userId } }, 422],
      ['people.update', { personId: ids.maria, version: 2, patch: { badge: 'x' } }, 422],
      ['people.update', { personId: ids.maria, version: 2, patch: {}, private: { privateNotes: 'x' } }, 422],
      ['people.update', { personId: ids.maria, version: 2, patch: { firstNam: 'x' } }, 422],
      [
        'sites.create',
        { code: 'S', name: 'S', timezone: 'America/New_York', weekStart: 0, isDefault: true },
        403,
      ],
      ['sites.update', { siteId: ids.site, version: 3, patch: { timezone: 'Europe/Paris' } }, 422],
      ['sites.update', { siteId: ids.site, version: 3, patch: { weekStart: 0 } }, 422],
      ['labor_classes.create', { code: 'L', name: 'L', kind: 'employee', isDefault: true }, 403],
      ['labor_classes.update', { classId: ids.class, patch: { isDefault: true } }, 422],
      ['templates.create', { ...template, isDefault: true }, 403],
      ['templates.update', { templateId: ids.template, patch: { siteId: ids.main } }, 422],
      ['shifts.update', { shiftId: ids.shift, version: 2, note: 'Other' }, 403],
      ['people.remove', { personId: ids.maria }, 404],
      ['people.set_wage', { personId: ids.maria }, 404],
      ['schedule.publish', { siteId: ids.site, weekStart: WEEK }, 404],
      ['shifts.remove', { shiftId: ids.shift }, 404],
      ['sites.archive', { siteId: ids.site }, 404],
      ['agencies.create_link', { vendorId: ids.agency }, 404],
      ['roles.set', {}, 404],
      ['settings.update', {}, 404],
      ['constructor', {}, 404],
      ['__proto__', {}, 404],
      ['people.create', { person: { ...person, startDate: 'soon' } }, 422],
    ];
    for (const [action, input, status] of refused)
      expect((await call('write', action, input)).status, `${action} ${JSON.stringify(input)}`).toBe(status);
    expect((await call('write', 'people.create', '{not json')).status).toBe(422);
    expect(await snapshot()).toEqual(before);
    expect(
      (await events('write')).some(
        (event) => event.action === '__proto__' || event.action === 'people.remove',
      ),
    ).toBe(false);
  }, 60_000);

  it('never changes a company that another app may use', async () => {
    const [shared] = await org.query<{ id: string }>(
      `insert into core.vendors (org_id, name, kinds) values ($1, 'Acme Supply', '{supplier}') returning id`,
      [org.orgId],
    );
    const before = await snapshot();
    expect(
      (await call('write', 'agencies.create', { name: 'acme supply', email: 'x@acme.example' })).status,
    ).toBe(409);
    expect((await call('write', 'agencies.create', { name: 'acme supply' })).error?.message).toMatch(
      /Another app already has/,
    );
    expect((await call('write', 'agencies.create', { name: 'brightway staffing' })).error?.message).toMatch(
      /already in Crew/,
    );
    expect(
      (await call('write', 'agencies.update', { vendorId: shared!.id, patch: { name: 'Mine' } })).status,
    ).toBe(404);
    expect(await snapshot()).toEqual(before);
    await org.query(`update core.vendors set kinds = '{supplier,temp_agency}' where id = $1`, [shared!.id]);
    expect(
      (await call('write', 'agencies.update', { vendorId: shared!.id, patch: { name: 'Mine' } })).status,
    ).toBe(403);
    await org.query('delete from core.vendors where id = $1', [shared!.id]);
  });

  it('an import adds, and changes nothing that is there', async () => {
    const open = async (rows: string[][]) => {
      const batch = await save('imports.create', {
        headers: ['n', 'f', 'l', 'p'],
        columns: ['employee_number', 'first_name', 'last_name', 'preferred_name'],
      });
      await save('imports.add_rows', {
        batchId: batch.id,
        rows: rows.map((cells, index) => ({ n: index + 2, cells })),
      });
      return batch.id as string;
    };
    const before = await snapshot();
    const id = await open([
      ['900', 'Sam', 'Secret', 'Sammy'],
      ['3001', 'New', 'Person', ''],
    ]);
    expect(await save('imports.check', { batchId: id })).toMatchObject({ update: 1, create: 1 });
    for (const dry of [true, false])
      expect((await call('write', 'imports.commit', { batchId: id }, { dry })).error?.message).toMatch(
        /only import new people/,
      );
    await save('imports.discard', { batchId: id });
    // The activity log says the file was thrown away; everything else is as it was.
    const after = await snapshot();
    expect({ ...after, 'crew.activity': null }).toEqual({ ...before, 'crew.activity': null });
  });

  it('an import tells nothing about someone who is there', async () => {
    const ask = async (firstName: string, lastName: string) => {
      const batch = await save('imports.create', {
        headers: ['n', 'f', 'l'],
        columns: ['employee_number', 'first_name', 'last_name'],
      });
      await save('imports.add_rows', {
        batchId: batch.id,
        rows: [{ n: 2, cells: ['900', firstName, lastName] }],
      });
      const checked = await save('imports.check', { batchId: batch.id });
      const got = await call('read', 'imports.get', { batchId: batch.id });
      const rows = (await call('read', 'imports.rows', { batchId: batch.id, action: 'all' })).data;
      const commit = await call('write', 'imports.commit', { batchId: batch.id }, { dry: true });
      await save('imports.discard', { batchId: batch.id });
      return JSON.stringify([
        checked,
        got.data.counts,
        rows.rows.map((row: { cells: unknown }) => ({ ...row, cells: null })),
        commit.status,
        commit.error,
      ]);
    };
    expect(await ask('Sam', 'Secret')).toBe(await ask('Other', 'Name'));
  }, 60_000);

  it('a file named like a token import gets nowhere with columns a token may not import', async () => {
    const { addImportRows, checkImport, createImportBatch } = await import('@/server/domain/imports');
    const batch = await createImportBatch(owner, {
      stream: 'people',
      fileName: 'API token: payroll.csv',
      fileSize: 1,
      headers: ['n', 'f', 'l', 'w'],
      columns: ['employee_number', 'first_name', 'last_name', 'wage_per_hour'],
      options: { makeAgencies: false },
    });
    await addImportRows(owner, batch.id, [{ rowNumber: 2, cells: ['7001', 'Pay', 'Roll', '55.00'] }]);
    await checkImport(owner, batch.id);
    for (const action of [
      'imports.get',
      'imports.rows',
      'imports.check',
      'imports.commit',
      'imports.undo',
      'imports.discard',
    ])
      expect((await call('write', action, { batchId: batch.id })).status, action).toBe(403);
  });

  it('caps the file of a token, and finds one person by number', async () => {
    const batch = await save('imports.create', { headers: ['f', 'l'], columns: ['first_name', 'last_name'] });
    const rows = (from: number, count: number) =>
      Array.from({ length: count }, (_, index) => ({ n: from + index, cells: ['A', 'B'] }));
    await save('imports.add_rows', { batchId: batch.id, rows: rows(2, 1000) });
    expect(
      (await call('write', 'imports.add_rows', { batchId: batch.id, rows: rows(1002, 1) })).error?.message,
    ).toMatch(/up to 1000/);
    await save('imports.discard', { batchId: batch.id });
    expect(
      (await call('read', 'people.list', { number: '900' })).data.map((row: { id: string }) => row.id),
    ).toEqual([ids.secret]);
    expect((await call('read', 'people.list', { number: '90' })).data).toEqual([]);
  });

  it('an import brings no pay, private details or badges, and makes no agencies', async () => {
    for (const column of [
      'wage_per_hour',
      'salary_per_year',
      'pay_type',
      'overtime_exempt',
      'emergency_name',
      'emergency_phone',
      'email',
      'phone',
      'badge',
    ]) {
      expect(
        (
          await call('write', 'imports.create', {
            headers: ['f', 'l', 'x'],
            columns: ['first_name', 'last_name', column],
          })
        ).error?.message,
        column,
      ).toMatch(/cannot import pay/);
    }
    expect(
      (
        await call('write', 'imports.create', {
          headers: ['f', 'l'],
          columns: ['first_name', 'last_name'],
          options: { makeAgencies: true },
        })
      ).status,
    ).toBe(422);
    const batch = await save('imports.create', {
      headers: ['f', 'l', 'a'],
      columns: ['first_name', 'last_name', 'agency'],
    });
    await save('imports.add_rows', {
      batchId: batch.id,
      rows: [{ n: 2, cells: ['Tom', 'Temp', 'Unknown Staffing'] }],
    });
    expect(await save('imports.check', { batchId: batch.id })).toMatchObject({ error: 1, create: 0 });
    // Someone turns it on from the import page: the token still does not bring it in.
    const { checkImport } = await import('@/server/domain/imports');
    await checkImport(owner, batch.id, { makeAgencies: true });
    expect((await call('write', 'imports.commit', { batchId: batch.id })).error?.message).toMatch(
      /cannot make agencies/,
    );
    await save('imports.discard', { batchId: batch.id });
  });

  it('works only on imports a token opened', async () => {
    const { createImportBatch } = await import('@/server/domain/imports');
    const mine = await createImportBatch(owner, {
      stream: 'people',
      fileName: 'people.csv',
      fileSize: 1,
      headers: ['f', 'l'],
      columns: ['first_name', 'last_name'],
    });
    for (const action of [
      'imports.get',
      'imports.rows',
      'imports.check',
      'imports.commit',
      'imports.undo',
      'imports.discard',
    ])
      expect((await call('write', action, { batchId: mine.id })).status, action).toBe(404);
    expect(
      (await call('write', 'imports.add_rows', { batchId: mine.id, rows: [{ n: 2, cells: ['a', 'b'] }] }))
        .status,
    ).toBe(404);
    expect((await call('write', 'imports.discard', { batchId: ids.batch })).status).toBe(409);
    expect(
      (await call('viewer', 'imports.create', { headers: ['f', 'l'], columns: ['first_name', 'last_name'] }))
        .status,
    ).toBe(403);
  });

  it('takes tokens only: no cookie, no CRM token, no bare request', async () => {
    const attempts: Record<string, string>[] = [
      {},
      { cookie: 'kitstak.session_token=abc' },
      { authorization: 'Bearer ks_live_abcdefghijklmnopqrstuvwxyz' },
    ];
    for (const headers of attempts) {
      const response = await endpoint.runAgentAction(
        new Request('http://localhost:3800/api/v1/agent/people.list', {
          method: 'POST',
          headers,
          body: '{}',
        }),
        'people.list',
      );
      expect(response.status).toBe(401);
    }
  });

  it('commits a write and its log line together, or neither', async () => {
    const before = await snapshot();
    eventLog.broken = true;
    const reply = await call('write', 'agencies.create', { name: 'Unlogged Staffing' });
    eventLog.broken = false;
    expect(reply.status).toBe(500);
    expect(await snapshot()).toEqual(before);
  });

  it('T-08 route status manifest for crew agent tokens', async () => {
    const manifest = [
      ['read', 'people.list', 200],
      ['crm', 'people.list', 403],
      ['viewer', 'people.list', 403],
    ] as const;
    for (const [key, action, status] of manifest) {
      const reply = await call(key, action, {});
      expect(reply.status, key + ' ' + action).toBe(status);
      if (status !== 200) expect(reply.data).toBeUndefined();
      if (status === 200) {
        const result = JSON.stringify(reply.data);
        expect(result).toContain('Secret');
        expect(result).not.toMatch(WAGE_CENTS);
        for (const value of ['Private words', 'Ana Emergency', '555-0177', 'BADGE-77'])
          expect(result).not.toContain(value);
      }
    }
  });

  it('DYN-26 rechecks Crew grants and active membership on every read and write with the same tokens', async () => {
    const actor = await org.member('member', 'Crew token holder');
    const pair = [org.orgId, actor.userId];
    await org.query("insert into crew.member_roles(org_id,user_id,role) values($1,$2,'admin')", pair);
    const grant = () =>
      org.query(
        `insert into core.member_roles(org_id,user_id,app,template,scopes) values($1,$2,'crew','crew.admin','{"site":"all"}')`,
        pair,
      );
    await grant();
    await org.query("insert into core.role_cutover(org_id,app) values($1,'crew')", [org.orgId]);
    const previous = process.env.KITSTAK_CORE_ROLE_APPS;
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'crew');
    try {
      await makeToken('liveRead', actor, ['crew:read']);
      await makeToken('liveWrite', actor, ['crew:write']);
      async function checkAccess(code: string, status: 200 | 401 | 403) {
        const expected = status === 401 ? 'UNAUTHENTICATED' : 'FORBIDDEN';
        for (const key of ['liveRead', 'liveWrite']) {
          const read = await call(key, 'people.list');
          expect(read.status, key + ' ' + code).toBe(status);
          if (status === 200) expect(JSON.stringify(read.data)).toContain(ids.secret);
          else {
            expect(read.error?.code).toBe(expected);
            expect(read.data).toBeUndefined();
          }
        }
        const write = await call('liveWrite', 'sites.create', {
          code,
          name: 'Test site ' + code,
          timezone: 'America/New_York',
          weekStart: 1,
        });
        expect(write.status, code).toBe(status);
        const saved = await org.query('select id from crew.sites where org_id=$1 and code=$2', [
          org.orgId,
          code,
        ]);
        if (status === 200) expect(saved).toEqual([{ id: write.data.id }]);
        else {
          expect(write.error?.code).toBe(expected);
          expect(write.data).toBeUndefined();
          expect(saved).toEqual([]);
        }
      }

      await checkAccess('DYN1', 200);
      await org.query("delete from core.member_roles where org_id=$1 and user_id=$2 and app='crew'", pair);
      expect(
        await org.query('select role from crew.member_roles where org_id=$1 and user_id=$2', pair),
      ).toEqual([{ role: 'admin' }]);
      await checkAccess('DYN2', 403);
      await grant();
      await checkAccess('DYN3', 200);
      await org.query(
        "update core.member set role='deactivated:member' where organization_id=$1 and user_id=$2",
        pair,
      );
      expect(
        await org.query(
          "select template from core.member_roles where org_id=$1 and user_id=$2 and app='crew'",
          pair,
        ),
      ).toEqual([{ template: 'crew.admin' }]);
      await checkAccess('DYN4', 401);
      await org.query("update core.member set role='member' where organization_id=$1 and user_id=$2", pair);
      // Deactivation permanently revokes personal tokens (0012), even after reactivation.
      await checkAccess('DYN5', 401);
      await makeToken('liveRead', actor, ['crew:read']);
      await makeToken('liveWrite', actor, ['crew:write']);
      await checkAccess('DYN6', 200);
      for (const key of ['liveRead', 'liveWrite']) {
        await scope.asSystem('test: revoke a Crew API token', () =>
          revokeApiToken(database.db, {
            orgId: org.orgId,
            tokenId: tokens[key]!.id,
            actorId: actor.userId,
            actorIsManager: false,
          }),
        );
      }
      await checkAccess('DYN7', 401);
    } finally {
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', previous);
      await org.query("delete from core.role_cutover where org_id=$1 and app='crew'", [org.orgId]);
    }
  });

  it('a revoked token, and an owner who must change their password, stop at once', async () => {
    await makeToken('gone', owner, ['crew:write']);
    expect((await call('gone', 'people.list')).status).toBe(200);
    await scope.asSystem('test: revoke a token', () =>
      revokeApiToken(database.db, {
        orgId: owner.orgId,
        tokenId: tokens.gone!.id,
        actorId: owner.userId,
        actorIsManager: false,
      }),
    );
    expect((await call('gone', 'people.list')).status).toBe(401);

    await org.query(
      `insert into core.account (id, account_id, provider_id, user_id, password, created_at, updated_at) values (gen_random_uuid(), $1::text, 'credential', $1::uuid, 'hash-x', now(), now())`,
      [owner.userId],
    );
    await org.query(
      `insert into core.password_change_required (user_id, credential_hash) values ($1, 'hash-x')`,
      [owner.userId],
    );
    expect((await call('write', 'people.list')).status).toBe(403);
    await org.query('delete from core.password_change_required where user_id = $1', [owner.userId]);
    expect((await call('write', 'people.list')).status).toBe(200);
  });
});

describe.skipIf(!ready)('unit of work under the database guard', async () => {
  const { sql } = await import('drizzle-orm');
  const { db, getDb } = await import('@/server/db');
  const { asLoginRole } = await import('@kitstak/db/login-role');
  const { asSystem, DB_GUARD_ROLE, dbGuardRefusals, withOrg } = await import('@/server/db/scope');
  const { currentUnitOfWork, runUnitOfWork } = await import('@/server/db/unit-of-work');
  let org: TestOrg;

  beforeAll(async () => {
    org = await createTestOrg('agent-unit');
  });
  afterAll(() => org?.destroy(), 120_000);

  const role = async (): Promise<string> =>
    ((await db.execute(sql`select current_user::text as name`)).rows[0] as { name: string }).name;

  it('runs as the plain role, and only the log line as the login', async () => {
    const seen = await withOrg(org.orgId, () =>
      runUnitOfWork(
        getDb(),
        async () => ({ inside: await role(), outside: await asSystem('test: another connection', role) }),
        {
          dryRun: false,
          beforeCommit: async (tx, output) => {
            const name = async () =>
              ((await tx.execute(sql`select current_user::text as name`)).rows[0] as { name: string }).name;
            expect(output.inside).toBe('crew_app');
            expect(await asLoginRole(tx, DB_GUARD_ROLE, name)).not.toBe('crew_app');
            expect(await name()).toBe('crew_app');
          },
        },
      ),
    );
    expect(seen.outside).not.toBe('crew_app');
    expect(currentUnitOfWork()).toBeNull();
  });

  it('a nested transaction is a savepoint of it, and a dry run leaves nothing', async () => {
    const add = (name: string) =>
      db.execute(
        sql`insert into crew.sites (org_id, code, name, timezone, week_start) values (${org.orgId}::uuid, ${name}, ${name}, 'UTC', 0)`,
      );
    const seen = await withOrg(org.orgId, () =>
      runUnitOfWork(
        getDb(),
        async () => {
          await add('A');
          await db.transaction(async () => add('B'));
          await expect(
            db.transaction(async () => {
              await add('C');
              throw new Error('stop');
            }),
          ).rejects.toThrow('stop');
          return ((await db.execute(sql`select count(*)::int as n from crew.sites`)).rows[0] as { n: number })
            .n;
        },
        { dryRun: true, beforeCommit: async () => undefined },
      ),
    );
    expect(seen).toBe(2);
    expect(await org.query('select 1 from crew.sites where org_id = $1', [org.orgId])).toEqual([]);
  });

  it('cannot see or write another workspace', async () => {
    const otherOrg = await createTestOrg('agent-unit-other');
    const attempt = withOrg(org.orgId, () =>
      runUnitOfWork(
        getDb(),
        () =>
          db.execute(
            sql`insert into crew.sites (org_id, code, name, timezone, week_start) values (${otherOrg.orgId}::uuid, 'X', 'X', 'UTC', 0)`,
          ),
        { dryRun: false, beforeCommit: async () => undefined },
      ),
    );
    await expect(attempt).rejects.toThrow();
    expect(dbGuardRefusals(true).join()).toContain('row-level security');
    expect(await otherOrg.query('select 1 from crew.sites where org_id = $1', [otherOrg.orgId])).toEqual([]);
    await otherOrg.destroy();
  }, 60_000);
});
