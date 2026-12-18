/**
 * The agent endpoint against the live database (docs/integration/AGENT_WRITE_API.md section 6), each
 * suite in a throwaway org: every allowlisted write as a dry run (leaves nothing) and then for real
 * (changes something, one event row), scope and role, other orgs, and what a token may not do.
 */
import { createApiToken, revokeApiToken } from '@kitstak/db/api-tokens';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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

const ready = await databaseReady([
  'pm.projects',
  'pm.builds',
  'pm.program_ledger',
  'core.record_links',
  'core.member_roles',
  'core.role_cutover',
  'core.api_tokens',
  'core.api_token_events',
]);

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

describe.skipIf(!ready)('agent endpoint (database)', () => {
  let org: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;
  let endpoint: typeof import('./endpoint');
  let allowlist: typeof import('./actions');
  let programs: typeof import('@/server/domain/programs');
  let db: typeof import('@/server/db').db;
  const tokens: Record<string, { token: string; id: string }> = {};
  const ids: Record<string, string> = {};

  async function makeToken(key: string, who: DomainContext, scopes: string[]): Promise<void> {
    const made = await createApiToken(db, {
      orgId: who.orgId,
      userId: who.userId,
      name: key,
      scopes,
      days: 7,
    });
    tokens[key] = { token: made.token, id: made.record.id };
  }

  async function call(
    key: string,
    action: string,
    input: unknown = {},
    options: { dry?: boolean; headers?: Record<string, string> } = {},
  ): Promise<Reply> {
    const request = new Request(`http://localhost:3400/api/v1/agent/${action}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${tokens[key]?.token ?? key}`,
        'x-forwarded-for': '203.0.113.9',
        ...(options.dry ? { 'x-kitstak-dry-run': '1' } : {}),
        ...options.headers,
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

  /** Row count and fingerprint of every org scoped table a write could touch. */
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
    programs = await import('@/server/domain/programs');
    ({ db } = await import('@/server/db'));
    programs.setProgramClock(() => new Date('2026-11-25T15:00:00Z'));
    org = await createTestOrg('agent');
    other = await createTestOrg('agent-other');
    owner = await org.member('owner', 'Maya Owner');
    const viewer = await org.member('viewer', 'Vic Viewer');
    const stranger = await other.member('owner', 'Other Owner');
    await org.query(
      `insert into pm.org_calendar (org_id, timezone, working_days, holidays) values ($1, 'America/Chicago', '{1,2,3,4,5}', '[]'::jsonb)`,
      [org.orgId],
    );
    tables = (
      await org.query<{ name: string }>(
        `select table_schema || '.' || table_name as name from information_schema.columns
         where column_name = 'org_id' and (table_schema = 'pm' or (table_schema = 'core' and table_name = 'record_links'))
           and (table_schema, table_name) in (select schemaname, tablename from pg_tables)
         order by 1`,
      )
    ).map((row) => row.name);
    await makeToken('write', owner, ['projects:write']);
    await makeToken('read', owner, ['projects:read']);
    await makeToken('viewer', viewer, ['projects:write']);
    await makeToken('crm', owner, ['crm:write', 'pulse:write']);
    await makeToken('stranger', stranger, ['projects:write']);
    const { createProject } = await import('@/server/domain');
    const theirs = await createProject(stranger, { name: 'Theirs', key: 'THR' });
    ids.theirs = theirs.id;
  }, 240_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    programs?.resetProgramClock();
    await org?.destroy();
    await other?.destroy();
  }, 120_000);

  it('runs every write as a dry run that leaves nothing, then for real with one event each', async () => {
    const { fixturePayload } = await import('@/server/domain/programs/fixture');
    const { listVariants } = programs;
    /** In order: each input may use what the ones before it made. `keep` remembers ids from the real answer. */
    const steps: {
      action: string;
      input: () => Input | Promise<Input>;
      keep?: (data: Reply['data']) => void;
    }[] = [
      { action: 'spaces.create', input: () => ({ name: 'Ops' }), keep: (data) => (ids.space = data.id) },
      {
        action: 'projects.create',
        input: () => ({ name: 'Frames', key: 'FRA', spaceId: ids.space }),
        keep: (data) => Object.assign(ids, { project: data.id, todo: data.statuses[0].id }),
      },
      {
        action: 'projects.update',
        input: () => ({ projectId: ids.project, patch: { description: 'All frames', health: 'at_risk' } }),
      },
      {
        action: 'statuses.create',
        input: () => ({ projectId: ids.project, name: 'Waiting', category: 'in_progress' }),
        keep: (data) => (ids.status = data.id),
      },
      { action: 'statuses.update', input: () => ({ statusId: ids.status, patch: { name: 'On hold' } }) },
      {
        action: 'sections.create',
        input: () => ({ projectId: ids.project, name: 'Week one' }),
        keep: (data) => (ids.section = data.id),
      },
      {
        action: 'labels.create',
        input: () => ({ projectId: ids.project, name: 'Rush' }),
        keep: (data) => (ids.label = data.id),
      },
      { action: 'fields.create', input: () => ({ projectId: ids.project, name: 'PO', type: 'text' }) },
      {
        action: 'milestones.create',
        input: () => ({ projectId: ids.project, name: 'Launch', dueDate: '2026-12-15' }),
        keep: (data) => (ids.milestone = data.id),
      },
      {
        action: 'milestones.update',
        input: () => ({ milestoneId: ids.milestone, patch: { name: 'Go live' } }),
      },
      {
        action: 'tasks.create',
        input: () => ({ projectId: ids.project, title: 'First', assigneeId: owner.userId }),
        keep: (data) => (ids.task = data.id),
      },
      {
        action: 'tasks.create_many',
        input: () => ({
          projectId: ids.project,
          tasks: [{ title: 'A' }, { title: 'B', sectionId: ids.section }],
        }),
        keep: (data) => (ids.task2 = data[0].id),
      },
      {
        action: 'tasks.update',
        input: () => ({ taskId: ids.task, patch: { title: 'First, renamed', dueDate: '2026-12-01' } }),
      },
      { action: 'tasks.move', input: () => ({ taskId: ids.task, statusId: ids.status }) },
      { action: 'tasks.set_labels', input: () => ({ taskId: ids.task, labelIds: [ids.label] }) },
      {
        action: 'tasks.add_dependency',
        input: () => ({ blockingTaskId: ids.task, blockedTaskId: ids.task2 }),
      },
      { action: 'tasks.comment', input: () => ({ taskId: ids.task, body: 'From the import' }) },
      { action: 'tasks.add_time', input: () => ({ taskId: ids.task, minutes: 30 }) },
      { action: 'tasks.set_done', input: () => ({ taskId: ids.task2, done: true }) },
      {
        action: 'programs.create',
        input: () => ({
          ...fixturePayload({ key: 'GLOVE', name: 'Gloves', ownerId: owner.userId, startDate: '2026-11-25' }),
        }),
      },
      { action: 'programs.update', input: () => ({ key: 'GLOVE', patch: { name: 'Glove kits' } }) },
      {
        action: 'programs.update_settings',
        input: async () => ({
          key: 'GLOVE',
          expectedVersion: (await programs.getProgramSettings(owner, 'GLOVE')).version,
          patch: { buildTitlePattern: '{variant} run' },
        }),
      },
      {
        action: 'variants.save_attributes',
        input: async () => ({ key: 'GLOVE', axes: await axesPlus('Pink', 'PK') }),
      },
      {
        action: 'variants.create',
        input: () => ({ key: 'GLOVE', rows: [{ name: 'Sample', key: 'SAMPLE' }] }),
        keep: (data) => (ids.variant = data.find((row: { key: string }) => row.key === 'SAMPLE').id),
      },
      {
        action: 'variants.update',
        input: async () => ({
          id: ids.variant,
          expectedVersion: await variantVersion(),
          patch: { name: 'Sample kit' },
        }),
      },
      { action: 'variants.set_rate', input: () => ({ variantId: ids.variant, unitPrice: '2.50' }) },
      { action: 'variants.retire', input: () => ({ id: ids.variant }) },
      { action: 'variants.restore', input: () => ({ id: ids.variant }) },
      {
        action: 'price_card.create_draft',
        input: () => ({ key: 'GLOVE', from: 'current', effectiveFrom: '2026-12-10' }),
        keep: (data) => Object.assign(ids, { draft: data.id }),
      },
      {
        action: 'price_card.update_draft',
        input: async () => ({
          versionId: ids.draft,
          expectedVersion: await draftVersion(),
          note: 'Winter prices',
        }),
      },
      {
        action: 'price_card.publish',
        input: async () => ({ versionId: ids.draft, expectedVersion: await draftVersion() }),
      },
      {
        action: 'charges.add',
        input: () => ({
          key: 'GLOVE',
          kind: 'setup',
          chargeOn: '2026-11-25',
          amountCents: '5000',
          label: 'Extra setup',
        }),
        keep: (data) => (ids.charge = data.id),
      },
      {
        action: 'charges.update',
        input: async () => ({
          id: ids.charge,
          expectedVersion: await chargeVersion(),
          patch: { label: 'Extra setup, day one' },
        }),
      },
      {
        action: 'builds.create',
        input: () => ({
          containerKey: 'GLOVE',
          variantId: ids.variant,
          buildDate: '2026-12-04',
          plannedQty: '25',
        }),
        keep: (data) => (ids.build = data.id),
      },
      {
        action: 'builds.create_many',
        input: () => ({
          key: 'GLOVE',
          rows: [{ variantId: ids.variant, buildDate: '2026-12-07', plannedQty: '10' }],
        }),
      },
      { action: 'builds.update', input: () => ({ taskId: ids.build, patch: { plannedQty: '30' } }) },
      { action: 'builds.cancel', input: () => ({ ids: [ids.build] }) },
      { action: 'builds.restore', input: () => ({ ids: [ids.build] }) },
      {
        action: 'output.log',
        input: async () => ({
          key: 'GLOVE',
          date: '2026-11-25',
          entries: [{ buildId: await buildOn('2026-11-25'), mode: 'add', qty: '40' }],
        }),
      },
      {
        action: 'schedules.create',
        input: () => ({
          key: 'GLOVE',
          input: {
            name: 'Saturdays',
            pattern: 'custom_days',
            days: [6],
            startsOn: '2026-12-05',
            lines: [{ variantId: ids.variant, qty: '5' }],
          },
        }),
        keep: (data) => (ids.schedule = data.id),
      },
      {
        action: 'schedules.update',
        input: async () => ({
          id: ids.schedule,
          expectedVersion: await scheduleVersion(),
          patch: { name: 'Saturday run' },
        }),
      },
      { action: 'schedules.pause', input: () => ({ id: ids.schedule }) },
      { action: 'schedules.resume', input: () => ({ id: ids.schedule }) },
      { action: 'schedules.end', input: () => ({ id: ids.schedule, endsOn: '2026-12-31' }) },
      {
        action: 'records.link',
        input: async () => ({
          from: { type: 'pm_program', id: await programId() },
          to: { type: 'pm_project', id: ids.project },
        }),
      },
      { action: 'projects.archive', input: () => ({ projectId: ids.project, archived: true }) },
      { action: 'projects.archive', input: () => ({ projectId: ids.project, archived: false }) },
    ];

    const axesPlus = async (label: string, code: string) => {
      const attributes = await programs.listAttributes(owner, 'GLOVE');
      return attributes.map((axis) => ({
        id: axis.id,
        name: axis.name,
        values: [
          ...axis.values.map((value) => ({ id: value.id, label: value.label, code: value.code })),
          ...(axis.name === 'Color' ? [{ label, code }] : []),
        ],
      }));
    };
    const variantVersion = async () =>
      (await listVariants(owner, 'GLOVE')).find((row) => row.id === ids.variant)!.version;
    const draftVersion = async () => (await programs.getCardVersion(owner, ids.draft!)).version;
    const chargeVersion = async () =>
      (await programs.listOneTimeCharges(owner, 'GLOVE')).find((row) => row.id === ids.charge)!.version;
    const scheduleVersion = async () =>
      (await programs.listSchedules(owner, 'GLOVE')).find((row) => row.id === ids.schedule)!.version;
    const programId = async () => (await programs.getProgramDetail(owner, 'GLOVE')).id;
    const buildOn = async (date: string) =>
      (
        await org.query<{ id: string }>(
          'select task_id::text as id from pm.builds where org_id = $1 and build_date = $2 order by task_id limit 1',
          [org.orgId, date],
        )
      )[0]!.id;

    for (const step of steps) {
      const input = await step.input();
      const before = await snapshot();
      const dry = await call('write', step.action, input, { dry: true });
      expect(dry, `${step.action} dry`).toMatchObject({ status: 200, meta: { dryRun: true } });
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
    // Ids only: no names, titles or amounts.
    // A random UUID can contain the digits of the test amount. Mask whole UUIDs only.
    const text = JSON.stringify(logged.map((event) => event.target)).replace(
      /"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}"/gi,
      '"<id>"',
    );
    for (const word of ['Frames', 'First', 'Sample', '5000', 'From the import'])
      expect(text).not.toContain(word);
    expect(
      logged.find((event) => event.action === 'programs.create' && !event.dry_run)?.target,
    ).toMatchObject({ key: 'GLOVE' });

    // Every write on the list was run, except links.add, which needs a CRM or WMS record.
    const writes = Object.entries(allowlist.AGENT_ACTIONS).flatMap(([name, action]) =>
      action.level === 'write' ? [name] : [],
    );
    expect(writes.filter((name) => !steps.some((step) => step.action === name)).sort()).toEqual([
      'links.add',
    ]);
  }, 180_000);

  it('a schedule patch changes only what it names', async () => {
    const schedule = () =>
      org.query(
        'select name, days, interval_weeks, lead_days, skip_holidays, skip_dates from pm.build_schedules where id = $1',
        [ids.schedule],
      );
    await org.query(
      `update pm.build_schedules set lead_days = 3, skip_holidays = false, skip_dates = '{2026-12-12}' where id = $1`,
      [ids.schedule],
    );
    const [before] = await schedule();
    const { version } = (await programs.listSchedules(owner, 'GLOVE')).find(
      (row) => row.id === ids.schedule,
    )!;
    expect(
      (
        await call('write', 'schedules.update', {
          id: ids.schedule,
          expectedVersion: version,
          patch: { name: 'Renamed' },
        })
      ).status,
    ).toBe(200);
    expect(await schedule()).toEqual([{ ...before, name: 'Renamed' }]);
  });

  it('answers every read with a read token, and logs none of them', async () => {
    const reads: [string, Input][] = [
      ['spaces.list', {}],
      ['people.list', {}],
      ['projects.list', { includeArchived: true }],
      ['projects.get', { key: 'fra' }],
      ['tasks.get', { key: 'FRA-1' }],
      ['programs.list', {}],
      ['programs.get', { key: 'GLOVE' }],
      ['programs.builds', { key: 'GLOVE' }],
      ['programs.output_sheet', { key: 'GLOVE', date: '2026-11-25' }],
    ];
    for (const [action, input] of reads) expect((await call('read', action, input)).status, action).toBe(200);
    expect(reads.map(([action]) => action).sort()).toEqual(
      Object.entries(allowlist.AGENT_ACTIONS)
        .flatMap(([name, action]) => (action.level === 'read' ? [name] : []))
        .sort(),
    );
    expect(await events('read')).toEqual([]);
  });

  it('describes the token and what it may run', async () => {
    const ask = async (key: string) => {
      const response = await endpoint.describeAgent(
        new Request('http://localhost:3400/api/v1/agent', {
          headers: { authorization: `Bearer ${tokens[key]!.token}` },
        }),
      );
      return { status: response.status, ...((await response.json()) as { data: Record<string, unknown> }) };
    };
    const write = await ask('write');
    expect(write.data).toMatchObject({
      app: 'projects',
      org: { id: org.orgId },
      role: 'owner',
      scopes: ['projects:read', 'projects:write'],
    });
    expect(write.data.actions).toContain('tasks.create');
    expect((await ask('read')).data.actions).not.toContain('tasks.create');
    expect((await ask('crm')).status).toBe(403);
    expect(JSON.stringify(write)).not.toContain(tokens.write!.token);
  });

  it('needs the scope and the role, and logs the refusals', async () => {
    const denied = () =>
      org.query(
        "SELECT id FROM core.audit_events WHERE org_id=$1 AND source='projects' AND action='auth.forbidden'",
        [org.orgId],
      );
    const before = (await denied()).length;
    const input = { name: 'Nope' };
    expect((await call('read', 'projects.create', input)).error?.message).toBe(
      'This token cannot change Projects data.',
    );
    expect((await call('crm', 'projects.create', input)).status).toBe(403);
    expect((await call('crm', 'projects.list')).status).toBe(403);
    expect((await call('viewer', 'projects.create', input)).status).toBe(403);
    // Only the refused read adds an app denial. Writes are in the token history.
    expect(await denied()).toHaveLength(before + 1);
    expect(
      await org.query("SELECT id FROM core.audit_events WHERE entity_id=$1 AND action='api_token.denied'", [
        tokens.viewer!.id,
      ]),
    ).toHaveLength(1);
    expect(await events('viewer')).toMatchObject([
      { action: 'projects.create', ok: false, error_code: 'FORBIDDEN', dry_run: false },
    ]);
  });

  it('T-07 rechecks the plan for reads and writes with the same token', async () => {
    const previous = process.env.ENTITLEMENTS_DEV_ALLOW_ALL;
    const unavailable = { status: 402, error: { code: 'NOT_ENTITLED' } };
    const readOnly = { status: 402, error: { code: 'plan.read_only' } };
    const readable = { status: 200 };
    const dryRun = { status: 200, meta: { dryRun: true } };
    type Expected = Pick<Reply, 'status' | 'meta'> & { error?: { code: string } };
    const check = async (read: Expected, write: Expected) => {
      expect(await call('write', 'projects.list')).toMatchObject(read);
      expect(await call('write', 'spaces.create', { name: 'Plan check' }, { dry: true })).toMatchObject(
        write,
      );
    };
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    try {
      await check(unavailable, unavailable);
      await org.query(
        `insert into core.entitlements (org_id,module,status,source) values ($1,'projects','active','manual')`,
        [org.orgId],
      );
      await check(readable, dryRun);
      // A subscription ending keeps reads. Do not reset the cache or reissue the token.
      await org.query(
        `update core.entitlements set status='canceled',source='stripe',current_period_end=now()-interval '1 minute'
           where org_id=$1 and module='projects'`,
        [org.orgId],
      );
      await check(readable, readOnly);
      await org.query(`delete from core.entitlements where org_id=$1 and module='projects'`, [org.orgId]);
      await check(unavailable, unavailable);
    } finally {
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', previous);
      await org.query(`delete from core.entitlements where org_id=$1 and module='projects'`, [org.orgId]);
    }
  });

  it('never reaches another organization, not even by id', async () => {
    expect(
      (await call('write', 'projects.update', { projectId: ids.theirs, patch: { name: 'Mine now' } })).status,
    ).toBe(404);
    expect((await call('write', 'tasks.create', { projectId: ids.theirs, title: 'X' })).status).toBe(404);
    expect((await call('stranger', 'projects.get', { key: 'FRA' })).status).toBe(404);
    const [row] = await org.query<{ name: string }>('select name from pm.projects where id = $1', [
      ids.theirs,
    ]);
    expect(row!.name).toBe('Theirs');
  });

  it('a person who is also in another organization acts only in the token organization', async () => {
    await org.query(
      'insert into core.member (id, organization_id, user_id, role, created_at) values (gen_random_uuid(), $1, $2, $3, now())',
      [other.orgId, owner.userId, 'owner'],
    );
    const list = await call('write', 'projects.list', { includeArchived: true });
    expect(list.data.map((project: { key: string }) => project.key)).not.toContain('THR');
    expect(
      (await call('write', 'projects.update', { projectId: ids.theirs, patch: { name: 'Mine now' } })).status,
    ).toBe(404);
  });

  it('refuses sharing, Pulse, deletes, unknown actions and misspelled fields', async () => {
    const before = await snapshot();
    const refused: [string, Input, number][] = [
      ['projects.create', { name: 'P', visibility: 'private' }, 403],
      ['projects.create', { name: 'P', members: [{ userId: owner.userId, role: 'owner' }] }, 403],
      ['projects.update', { projectId: ids.project, patch: { visibility: 'private' } }, 403],
      ['projects.update', { projectId: ids.project, patch: { settings: { a: 1 } } }, 403],
      ['programs.update', { key: 'GLOVE', patch: { visibility: 'private' } }, 403],
      [
        'programs.update_settings',
        { key: 'GLOVE', expectedVersion: 1, patch: { moneyMinRole: 'viewer' } },
        403,
      ],
      ['spaces.create', { name: 'S', isPrivate: true }, 403],
      [
        'records.link',
        { from: { type: 'pm_project', id: ids.project }, to: { type: 'pulse_job', id: ids.project } },
        403,
      ],
      [
        'records.link',
        {
          from: { type: 'pm_project', id: ids.project },
          to: { type: 'crm_deal', id: ids.project },
          cache: { url: 'https://x.test' },
        },
        403,
      ],
      ['projects.update', { projectId: ids.project, patch: { ownerId: owner.userId } }, 403],
      ['projects.update', { projectId: ids.project, patch: { crmCustomerId: ids.project } }, 403],
      ['programs.update', { key: 'GLOVE', patch: { ownerId: owner.userId } }, 403],
      [
        'builds.create',
        { containerKey: 'GLOVE', buildDate: '2026-12-04', plannedQty: '1', rateOverride: '9', reason: 'x' },
        403,
      ],
      ['builds.update', { taskId: ids.build, patch: { rateOverride: null } }, 403],
      ['builds.update', { taskId: ids.build, patch: { assigneeId: ids.theirs } }, 403],
      ['links.remove', { linkId: ids.project }, 404],
      ['records.unlink', { linkId: ids.project }, 404],
      ['projects.delete', { projectId: ids.project }, 404],
      ['tasks.delete', { taskIds: [ids.task] }, 404],
      ['constructor', {}, 404],
      ['__proto__', {}, 404],
      ['tasks.update', { taskId: ids.task, patch: { dueDat: '2026-12-01' } }, 422],
      ['tasks.create', { projectId: ids.project }, 422],
    ];
    for (const [action, input, status] of refused)
      expect((await call('write', action, input)).status, `${action} ${JSON.stringify(input)}`).toBe(status);
    expect(
      (await call('write', 'tasks.update', { taskId: ids.task, patch: { dueDat: 'x' } })).error?.fields,
    ).toEqual({ 'patch.dueDat': 'This field is not known.' });
    expect((await call('write', 'tasks.create', '{not json')).status).toBe(422);
    expect(await snapshot()).toEqual(before);
    // The caller's own text never becomes the logged action.
    expect(
      (await events('write')).some(
        (event) => event.action === '__proto__' || event.action === 'projects.delete',
      ),
    ).toBe(false);
  });

  it('fills an empty description and never replaces one', async () => {
    const task = await call('write', 'tasks.create', { projectId: ids.project, title: 'Described' });
    expect(
      (await call('write', 'tasks.update', { taskId: task.data.id, patch: { description: '<p>One</p>' } }))
        .status,
    ).toBe(200);
    expect(
      (await call('write', 'tasks.update', { taskId: task.data.id, patch: { title: 'Still fine' } })).status,
    ).toBe(200);
    for (const description of ['<p>Two</p>', null, '']) {
      expect(
        (await call('write', 'tasks.update', { taskId: task.data.id, patch: { description } })).status,
      ).toBe(403);
      expect(
        (await call('write', 'projects.update', { projectId: ids.project, patch: { description } })).status,
      ).toBe(403);
      expect((await call('write', 'programs.update', { key: 'GLOVE', patch: { description } })).status).toBe(
        403,
      );
    }
    const [row] = await org.query<{ description: string }>('select description from pm.tasks where id = $1', [
      task.data.id,
    ]);
    expect(row!.description).toBe('<p>One</p>');
  });

  it('cleans the description it puts on a program', async () => {
    await org.query(`update pm.projects set description = null where org_id = $1 and key = 'GLOVE'`, [
      org.orgId,
    ]);
    expect(
      (
        await call('write', 'programs.update', {
          key: 'GLOVE',
          patch: { description: '<p>Kits</p><img src=x onerror=alert(1)>' },
        })
      ).status,
    ).toBe(200);
    const [row] = await org.query<{ description: string }>(
      `select description from pm.projects where org_id = $1 and key = 'GLOVE'`,
      [org.orgId],
    );
    expect(row!.description).toContain('Kits');
    expect(row!.description).not.toContain('onerror');
  });

  it('links only what its owner can open', async () => {
    const { createProject } = await import('@/server/domain');
    const member = await org.member('member', 'Max Member');
    const secret = await createProject(owner, { name: 'Secret plan', key: 'SEC', visibility: 'private' });
    const mine = await createProject(member, { name: 'Mine', key: 'MIN' });
    await makeToken('member', member, ['projects:write']);
    const reply = await call('member', 'records.link', {
      from: { type: 'pm_project', id: mine.id },
      to: { type: 'pm_project', id: secret.id },
    });
    expect(reply.status).toBe(404);
    expect(JSON.stringify(reply)).not.toContain('Secret plan');
    const variant = { type: 'pm_variant', id: ids.variant };
    expect(
      (
        await call('member', 'records.link', {
          from: variant,
          to: { type: 'core_item', id: ids.variant },
          relation: 'uses_kit',
        })
      ).status,
    ).toBe(403);
  });

  it('logs which builds a batch touched', async () => {
    const cancelled = (await events('write')).find(
      (event) => event.action === 'builds.cancel' && !event.dry_run,
    );
    expect(cancelled?.target).toMatchObject({ count: 1, ids: [ids.build] });
  });

  it('runs two writes of a token at once, not more', async () => {
    await makeToken('busy', owner, ['projects:write']);
    const replies = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        call('busy', 'tasks.create', { projectId: ids.project, title: `Busy ${index}` }),
      ),
    );
    const statuses = replies.map((reply) => reply.status);
    expect(statuses.filter((status) => status === 200).length).toBeGreaterThanOrEqual(1);
    expect(statuses.filter((status) => status === 429).length).toBeGreaterThanOrEqual(1);
    expect((await call('busy', 'tasks.create', { projectId: ids.project, title: 'After' })).status).toBe(200);
  });

  it('takes tokens only: no cookie, no CRM token, no bare request', async () => {
    const attempts: Record<string, string>[] = [
      {},
      { cookie: 'kitstak.session_token=abc' },
      { authorization: 'Bearer ks_live_abcdefghijklmnopqrstuvwxyz' },
    ];
    for (const headers of attempts) {
      const response = await endpoint.runAgentAction(
        new Request('http://localhost:3400/api/v1/agent/projects.list', {
          method: 'POST',
          headers,
          body: '{}',
        }),
        'projects.list',
      );
      expect(response.status).toBe(401);
    }
  });

  it('commits a write and its log line together, or neither', async () => {
    const before = await snapshot();
    eventLog.broken = true;
    const reply = await call('write', 'tasks.create', { projectId: ids.project, title: 'Unlogged' });
    eventLog.broken = false;
    expect(reply.status).toBe(500);
    expect(await snapshot()).toEqual(before);
  });

  it('undoes the whole batch when one task is wrong', async () => {
    const before = await snapshot();
    const reply = await call('write', 'tasks.create_many', {
      projectId: ids.project,
      tasks: [{ title: 'Good' }, { title: 'Bad', statusId: '99999999-9999-4999-8999-999999999999' }],
    });
    expect(reply.status).toBeGreaterThanOrEqual(400);
    expect(await snapshot()).toEqual(before);
  });

  it('limits records per token, charges refused requests, and says when to try again', async () => {
    await makeToken('flood', owner, ['projects:write']);
    const tasks = Array.from({ length: 100 }, (_, index) => ({ title: `T${index}` }));
    let last: Reply | undefined;
    for (let i = 0; i < 12 && last?.status !== 429; i += 1) {
      // 100 tokens each: the input is valid, the project is not, so nothing is made.
      last = await call('flood', 'tasks.create_many', { projectId: ids.theirs, tasks });
    }
    expect(last).toMatchObject({ status: 429, error: { code: 'RATE_LIMITED' } });
    expect(Number(last!.retryAfter)).toBeGreaterThan(0);
    expect((await events('flood')).every((event) => event.error_code === 'NOT_FOUND')).toBe(true);
  });

  it('T-08 route status manifest for projects agent tokens', async () => {
    const manifest = [
      ['read', 'projects.list', 200],
      ['crm', 'projects.list', 403],
      ['viewer', 'projects.create', 403],
    ] as const;
    for (const [key, action, status] of manifest) {
      const reply = await call(key, action, action === 'projects.create' ? { name: 'Denied' } : {});
      expect(reply.status, key + ' ' + action).toBe(status);
      if (status !== 200) expect(reply.data).toBeUndefined();
    }
  });

  it('a revoked token, and an owner who must change their password, stop at once', async () => {
    await makeToken('gone', owner, ['projects:write']);
    expect((await call('gone', 'projects.list')).status).toBe(200);
    await revokeApiToken(db, {
      orgId: org.orgId,
      tokenId: tokens.gone!.id,
      actorId: owner.userId,
      actorIsManager: false,
    });
    expect((await call('gone', 'projects.list')).status).toBe(401);

    await org.query(
      `insert into core.account (id, account_id, provider_id, user_id, password, created_at, updated_at) values (gen_random_uuid(), $1::text, 'credential', $1::uuid, 'hash-x', now(), now())`,
      [owner.userId],
    );
    await org.query(
      `insert into core.password_change_required (user_id, credential_hash) values ($1, 'hash-x')`,
      [owner.userId],
    );
    expect((await call('write', 'projects.list')).status).toBe(403);
    await org.query('delete from core.password_change_required where user_id = $1', [owner.userId]);
    expect((await call('write', 'projects.list')).status).toBe(200);
  });

  it('DYN-26 rechecks the same token on every read and write after Projects grant removal, suspension and restoration', async () => {
    const roles = process.env.KITSTAK_CORE_ROLE_APPS;
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'core,projects');
    try {
      const actor = await org.member('admin', 'Agent Administrator');
      const args = [org.orgId, actor.userId];
      const grant = () =>
        org.query(
          `insert into core.member_roles(org_id,user_id,app,template,scopes)
         values ($1,$2,'projects','projects.admin','{"project":"all"}')`,
          args,
        );
      const membership = (role: string) =>
        org.query('update core.member set role=$3 where organization_id=$1 and user_id=$2 returning role', [
          ...args,
          role,
        ]);
      await org.query(
        "insert into core.member_roles(org_id,user_id,app,template) values($1,$2,'core','core.admin')",
        args,
      );
      await grant();
      await org.query("insert into core.role_cutover(org_id,app) values($1,'core'),($1,'projects')", [
        org.orgId,
      ]);
      await makeToken('live', actor, ['projects:write']);
      const list = (token = 'live') => call(token, 'projects.list');
      const create = (key: string, token = 'live') =>
        call(token, 'projects.create', { key, name: 'Agent ' + key });
      const rows = (key: string) =>
        org.query('select key from pm.projects where org_id=$1 and key=$2', [org.orgId, key]);
      const allowed = async (key: string, token = 'live') => {
        expect((await create(key, token)).status).toBe(200);
        expect(await rows(key)).toEqual([{ key }]);
        const reply = await list(token);
        expect(reply.status).toBe(200);
        expect(reply.data).toContainEqual(expect.objectContaining({ key }));
      };
      const refused = async (key: string, token = 'live') => {
        for (const reply of [await list(token), await create(key, token)]) {
          expect(reply).toMatchObject({ status: 401, error: { code: 'UNAUTHENTICATED' } });
          expect(reply.data).toBeUndefined();
        }
        expect(await rows(key)).toEqual([]);
      };
      await allowed('BEF');
      // A downgrade keeps read admission but strips write rights even though
      // the legacy membership and the independent Core role are both admin.
      await org.query(
        "update core.member_roles set template='projects.viewer' where org_id=$1 and user_id=$2 and app='projects'",
        args,
      );
      expect((await list()).status).toBe(200);
      expect(await create('LOW')).toMatchObject({ status: 403, error: { code: 'FORBIDDEN' } });
      expect(await rows('LOW')).toEqual([]);
      await org.query(
        "delete from core.member_roles where org_id=$1 and user_id=$2 and app='projects'",
        args,
      );
      expect(
        await org.query('select role from core.member where organization_id=$1 and user_id=$2', args),
      ).toEqual([{ role: 'admin' }]);
      await refused('OFF');
      await grant();
      await allowed('AGN');

      // Suspension retains the assignment but revokes the credential permanently (0012).
      expect(await membership('deactivated:admin')).toEqual([{ role: 'deactivated:admin' }]);
      await refused('SUS');
      expect(
        await org.query(
          "select template from core.member_roles where org_id=$1 and user_id=$2 and app='projects'",
          args,
        ),
      ).toEqual([{ template: 'projects.admin' }]);
      expect(
        await org.query('select revoked_at is not null as revoked from core.api_tokens where id=$1', [
          tokens.live!.id,
        ]),
      ).toEqual([{ revoked: true }]);
      expect(await membership('admin')).toEqual([{ role: 'admin' }]);
      await refused('OLD');
      expect((await events('live')).filter((event) => event.ok)).toHaveLength(2);
      await makeToken('fresh', actor, ['projects:write']);
      await allowed('END', 'fresh');
      // A mixed-case suspension later in the role list also permanently
      // revokes the fresh credential (0054), even with an active-looking prefix.
      await membership('admin, DeAcTiVaTeD:admin');
      await refused('MIX', 'fresh');
      await membership('admin');
      await refused('RST', 'fresh');
      expect(await events('fresh')).toMatchObject([{ action: 'projects.create', ok: true }]);
    } finally {
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', roles);
      await org.query("delete from core.role_cutover where org_id=$1 and app in ('core','projects')", [
        org.orgId,
      ]);
    }
  }, 60_000);
});
