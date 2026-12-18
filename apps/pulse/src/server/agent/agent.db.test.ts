/**
 * The agent endpoint against the live database with the database guard on (docs/integration/
 * AGENT_WRITE_API.md section 6), in throwaway orgs: every allowlisted write as a dry run (leaves
 * nothing) and then for real (changes something, one event row), scope and role, other orgs, and what
 * a token may not do.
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

/** A day in the past, so work can be dated on it. */
const dayAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
const DAY = dayAgo(3);
const OTHER_DAY = dayAgo(4);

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
    const request = new Request(`http://localhost:3500/api/v1/agent/${action}`, {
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
         where column_name = 'org_id' and (table_schema in ('pulse', 'pm') or (table_schema = 'core' and table_name = 'record_links'))
           and (table_schema, table_name) in (select schemaname, tablename from pg_tables)
         order by 1`,
      )
    ).map((row) => row.name);
    await makeToken('write', owner, ['pulse:write']);
    await makeToken('read', owner, ['pulse:read']);
    await makeToken('viewer', viewer, ['pulse:write']);
    await makeToken('crm', owner, ['crm:write', 'projects:write']);
    await makeToken('stranger', stranger, ['pulse:write']);
    const { createClient, quickAddJob } = await import('@/server/domain');
    ids.theirClient = (await createClient(stranger, { name: 'Theirs' })).id;
    ids.theirJob = (await quickAddJob(stranger, { clientId: ids.theirClient, name: 'Their job' })).id;
  }, 120_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await org?.destroy();
    await other?.destroy();
  }, 120_000);

  it('runs every write as a dry run that leaves nothing, then for real with one event each', async () => {
    /** In order: each input may use what the ones before it made. `keep` remembers ids from the real answer. */
    const steps: {
      action: string;
      input: () => Input | Promise<Input>;
      keep?: (data: Reply['data']) => void;
    }[] = [
      {
        action: 'sites.create',
        input: () => ({ name: 'Dock two', timezone: 'America/Chicago' }),
        keep: (data) => (ids.site = data.id),
      },
      { action: 'sites.update', input: () => ({ siteId: ids.site, patch: { name: 'Dock 2' } }) },
      {
        action: 'clients.create',
        input: () => ({ name: 'Acme Frames', notes: 'Calls on Monday' }),
        keep: (data) => (ids.client = data.id),
      },
      { action: 'clients.update', input: () => ({ clientId: ids.client, patch: { phone: '555 0100' } }) },
      {
        action: 'job_types.create',
        input: () => ({ name: 'Glove kits' }),
        keep: (data) => (ids.jobType = data.id),
      },
      { action: 'job_types.update', input: () => ({ jobTypeId: ids.jobType, patch: { unitLabel: 'kits' } }) },
      {
        action: 'labor_classes.create',
        input: () => ({ name: 'Packer', code: 'PACK' }),
        keep: (data) => (ids.class = data.id),
      },
      {
        action: 'labor_classes.update',
        input: () => ({ laborClassId: ids.class, patch: { name: 'Packers' } }),
      },
      {
        action: 'labor_rates.create',
        input: () => ({ laborClassId: ids.class, effectiveFrom: OTHER_DAY, wageCents: 1800 }),
        keep: (data) => (ids.rate = data.id),
      },
      { action: 'labor_rates.update', input: () => ({ rateId: ids.rate, patch: { wageCents: 1900 } }) },
      {
        action: 'items.create',
        input: () => ({ sku: 'BOX-1', name: 'Box', unitCost: '0.5' }),
        keep: (data) => (ids.item = data.id),
      },
      { action: 'items.update', input: () => ({ itemId: ids.item, patch: { unitCost: '0.6' } }) },
      {
        action: 'services.create',
        input: () => ({ name: 'Relabel', defaultPrice: '1.25' }),
        keep: (data) => (ids.service = data.id),
      },
      {
        action: 'services.update',
        input: () => ({ serviceId: ids.service, patch: { defaultPrice: '1.5' } }),
      },
      {
        action: 'jobs.create',
        input: () => ({
          name: 'Winter gloves',
          number: 'WG-1',
          clientId: ids.client,
          jobTypeId: ids.jobType,
          plannedUnits: '1000',
          unitPrice: '2',
          quote: { units: '1000', revenueCents: 200_000, laborHours: '50', laborCents: 120_000 },
        }),
        keep: (data) => (ids.job = data.id),
      },
      {
        action: 'jobs.update',
        input: () => ({ jobId: ids.job, patch: { poNumber: 'PO-7', dueDate: '2030-01-01' } }),
      },
      { action: 'jobs.set_status', input: () => ({ jobId: ids.job, status: 'active' }) },
      { action: 'jobs.set_price', input: () => ({ jobId: ids.job, effectiveFrom: DAY, unitPrice: '2.25' }) },
      {
        action: 'jobs.save_plan',
        input: () => ({
          jobId: ids.job,
          plan: 'budget',
          input: { units: '1000', laborHours: '45', laborCents: 100_000 },
        }),
      },
      { action: 'notes.add', input: () => ({ jobId: ids.job, body: 'From the import' }) },
      {
        action: 'production.save',
        input: () => ({
          jobId: ids.job,
          workDate: DAY,
          laborClassId: ids.class,
          unitsGood: '100',
          headcount: '4',
          hours: '8',
        }),
        keep: (data) => (ids.entry = data.entry.id),
      },
      {
        action: 'production.save_many',
        input: () => ({
          entries: [
            { jobId: ids.job, workDate: OTHER_DAY, laborClassId: ids.class, unitsGood: '90', hours: '8' },
            { jobId: ids.job, workDate: OTHER_DAY, shift: 'night', unitsGood: '10', hours: '2' },
          ],
        }),
      },
      {
        action: 'indirect.save',
        input: () => ({ workDate: DAY, reason: 'cleanup', hours: '2', laborClassId: ids.class }),
      },
      {
        action: 'indirect.save_many',
        input: () => ({
          entries: [
            { workDate: DAY, reason: 'meeting', hours: '1' },
            { workDate: OTHER_DAY, reason: 'training', hours: '1' },
          ],
        }),
      },
      {
        action: 'paid_hours.save',
        input: () => ({ workDate: DAY, laborClassId: ids.class, paidHours: '10' }),
      },
      {
        action: 'paid_hours.save_many',
        input: () => ({ entries: [{ workDate: OTHER_DAY, laborClassId: ids.class, paidHours: '11' }] }),
      },
      {
        action: 'materials.save',
        input: () => ({ jobId: ids.job, usageDate: DAY, itemId: ids.item, quantityUsed: '100' }),
      },
      {
        action: 'materials.save_many',
        input: () => ({
          entries: [{ jobId: ids.job, usageDate: DAY, itemSku: 'TAPE', quantityUsed: '3', unitCost: '1' }],
        }),
      },
      {
        action: 'costs.save',
        input: () => ({ jobId: ids.job, costDate: DAY, category: 'freight', amountCents: 5000 }),
      },
      {
        action: 'costs.save_many',
        input: () => ({ entries: [{ costDate: DAY, category: 'equipment', amountCents: 900 }] }),
      },
      {
        action: 'revenue.save',
        input: () => ({ jobId: ids.job, revenueDate: DAY, kind: 'fee', amountCents: 700 }),
      },
      {
        action: 'revenue.save_many',
        input: () => ({
          entries: [{ clientId: ids.client, revenueDate: DAY, kind: 'credit', amountCents: 100 }],
        }),
      },
      {
        action: 'service_entries.save',
        input: () => ({ vasServiceId: ids.service, jobId: ids.job, workDate: DAY, quantity: '10' }),
      },
      {
        action: 'service_entries.save_many',
        input: () => ({
          entries: [{ vasServiceId: ids.service, clientId: ids.client, workDate: DAY, quantity: '5' }],
        }),
      },
      {
        action: 'imports.create',
        input: () => ({ stream: 'clients', headers: ['client_code', 'name'] }),
        keep: (data) => (ids.batch = data.id),
      },
      {
        action: 'imports.add_rows',
        input: () => ({
          batchId: ids.batch,
          rows: [
            { n: 2, cells: ['BETA', 'Beta Goods'] },
            { n: 3, cells: ['GAMMA', 'Gamma Foods'] },
          ],
          done: true,
        }),
      },
      { action: 'imports.check', input: () => ({ batchId: ids.batch }) },
      { action: 'imports.commit', input: () => ({ batchId: ids.batch }) },
      { action: 'imports.undo', input: () => ({ batchId: ids.batch }) },
      {
        action: 'imports.create',
        input: () => ({ stream: 'items', name: 'Second file', headers: ['sku', 'name'] }),
        keep: (data) => (ids.batch2 = data.id),
      },
      { action: 'imports.discard', input: () => ({ batchId: ids.batch2 }) },
      { action: 'jobs.set_status', input: () => ({ jobId: ids.job, status: 'on_hold' }) },
      { action: 'jobs.archive', input: () => ({ jobId: ids.job, archived: true }) },
      { action: 'jobs.archive', input: () => ({ jobId: ids.job, archived: false }) },
      { action: 'jobs.set_status', input: () => ({ jobId: ids.job, status: 'active' }) },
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
    // Ids only: no names, notes, wages or amounts.
    // Only complete UUIDs may contain the wage or cost digits by coincidence.
    const text = JSON.stringify(logged.map((event) => event.target)).replace(
      /"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"/gi,
      '"uuid"',
    );
    for (const word of ['Acme', 'Winter', 'WG-1', 'Monday', '1900', '5000', 'From the import', 'BETA'])
      expect(text).not.toContain(word);
    expect(
      logged.find((event) => event.action === 'production.save' && !event.dry_run)?.target,
    ).toMatchObject({ ids: [ids.entry] });
    expect(
      (
        logged.find((event) => event.action === 'production.save_many' && !event.dry_run)?.target
          .ids as string[]
      ).length,
    ).toBe(2);

    const writes = Object.entries(allowlist.AGENT_ACTIONS).flatMap(([name, action]) =>
      action.level === 'write' ? [name] : [],
    );
    expect(writes.filter((name) => !steps.some((step) => step.action === name))).toEqual([]);
  }, 240_000);

  it('a token write is the person it belongs to in the activity log', async () => {
    const [row] = await org.query<{ actor_id: string; actor_kind: string }>(
      `select actor_id, actor_kind from pulse.activity where org_id = $1 and verb = 'job.created'`,
      [org.orgId],
    );
    expect(row).toEqual({ actor_id: owner.userId, actor_kind: 'user' });
  });

  it('answers every read with a read token, and logs none of them', async () => {
    const reads: [string, Input][] = [
      ['settings.get', {}],
      ['people.list', {}],
      ['sites.list', {}],
      ['clients.list', { q: 'acme' }],
      ['job_types.list', {}],
      ['labor_classes.list', {}],
      ['labor_rates.list', { laborClassId: ids.class }],
      ['labor_rates.preview', { laborClassId: ids.class, effectiveFrom: OTHER_DAY, wageCents: 2000 }],
      ['items.list', {}],
      ['services.list', {}],
      ['jobs.list', { tab: 'all' }],
      ['jobs.get', { job: 'wg-1' }],
      ['production.list', { jobId: ids.job }],
      ['production.day', { date: DAY }],
      ['indirect.list', {}],
      ['paid_hours.list', {}],
      ['materials.list', { jobId: ids.job }],
      ['costs.list', {}],
      ['revenue.list', {}],
      ['service_entries.list', {}],
      ['imports.streams', {}],
      ['imports.template', { stream: 'jobs' }],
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
    expect(answers['production.list']!.data.rows.length).toBe(3);
    const columns = (answers['imports.template']!.data as { key: string }[]).map((column) => column.key);
    expect(columns).toContain('job_number');
    expect(columns).not.toContain('crm_deal_id');
    expect(JSON.stringify(answers['imports.streams']!.data)).not.toContain('time_punches');
    expect(await events('read')).toEqual([]);
  }, 60_000);

  it('describes the token and what it may run', async () => {
    const ask = async (key: string) => {
      const response = await endpoint.describeAgent(
        new Request('http://localhost:3500/api/v1/agent', {
          headers: { authorization: `Bearer ${tokens[key]!.token}` },
        }),
      );
      return { status: response.status, ...((await response.json()) as { data: Record<string, unknown> }) };
    };
    const write = await ask('write');
    expect(write.data).toMatchObject({
      app: 'pulse',
      org: { id: org.orgId },
      role: 'owner',
      scopes: ['pulse:read', 'pulse:write'],
    });
    expect(write.data.actions).toContain('jobs.create');
    expect((await ask('read')).data.actions).not.toContain('jobs.create');
    expect((await ask('crm')).status).toBe(403);
    expect(JSON.stringify(write)).not.toContain(tokens.write!.token);
  });

  it('needs the scope and the role, and logs the refusals', async () => {
    const input = { name: 'Nope' };
    expect((await call('read', 'clients.create', input)).error?.message).toBe(
      'This token cannot change Pulse data.',
    );
    expect((await call('crm', 'clients.create', input)).status).toBe(403);
    expect((await call('crm', 'jobs.list')).status).toBe(403);
    expect((await call('viewer', 'clients.create', input)).status).toBe(403);
    expect((await call('viewer', 'labor_rates.list')).status).toBe(403);
    expect(await events('viewer')).toMatchObject([
      { action: 'clients.create', ok: false, error_code: 'FORBIDDEN', dry_run: false },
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
      expect(await call('write', 'jobs.list')).toMatchObject(read);
      expect(await call('write', 'clients.create', { name: 'Plan check' }, { dry: true })).toMatchObject(
        write,
      );
    };
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    try {
      await check(unavailable, unavailable);
      await org.query(
        `insert into core.entitlements (org_id,module,status,source) values ($1,'pulse','active','manual')`,
        [org.orgId],
      );
      await check(readable, dryRun);
      // A subscription ending keeps reads. Do not reset the cache or reissue the token.
      await org.query(
        `update core.entitlements set status='canceled',source='stripe',current_period_end=now()-interval '1 minute'
           where org_id=$1 and module='pulse'`,
        [org.orgId],
      );
      await check(readable, readOnly);
      await org.query(`delete from core.entitlements where org_id=$1 and module='pulse'`, [org.orgId]);
      await check(unavailable, unavailable);
    } finally {
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', previous);
      await org.query(`delete from core.entitlements where org_id=$1 and module='pulse'`, [org.orgId]);
    }
  });

  it('never reaches another organization, not even by id', async () => {
    expect(
      (await call('write', 'clients.update', { clientId: ids.theirClient, patch: { name: 'Mine now' } }))
        .status,
    ).toBe(404);
    expect(
      (await call('write', 'jobs.update', { jobId: ids.theirJob, patch: { poNumber: 'X' } })).status,
    ).toBe(404);
    expect(
      (await call('write', 'production.save', { jobId: ids.theirJob, workDate: DAY, hours: '1' })).status,
    ).toBe(404);
    expect(
      (await call('write', 'items.update', { itemId: ids.item, patch: { clientId: ids.theirClient } }))
        .status,
    ).toBeGreaterThanOrEqual(404);
    expect((await call('stranger', 'jobs.get', { job: ids.job })).status).toBe(404);
    expect((await call('stranger', 'imports.get', { batchId: ids.batch })).status).toBe(404);
    // Also a person of the other organization, acting with a token of this one.
    await org.query(
      'insert into core.member (id, organization_id, user_id, role, created_at) values (gen_random_uuid(), $1, $2, $3, now())',
      [other.orgId, owner.userId, 'owner'],
    );
    expect((await call('write', 'jobs.get', { job: ids.theirJob })).status).toBe(404);
    expect(
      (await call('write', 'jobs.list', { tab: 'all' })).data.map((job: { name: string }) => job.name),
    ).not.toContain('Their job');
    const [row] = await org.query<{ name: string }>('select name from pulse.clients where id = $1', [
      ids.theirClient,
    ]);
    expect(row!.name).toBe('Theirs');
  });

  it('refuses links, defaults, owners, unknown actions and misspelled fields', async () => {
    const before = await snapshot();
    const link = { targetType: 'crm_deal', targetId: ids.job };
    const refused: [string, Input, number][] = [
      ['jobs.create', { name: 'J', clientId: ids.client, links: [link] }, 403],
      ['jobs.create', { name: 'J', clientId: ids.client, links: [] }, 403],
      ['jobs.create', { name: 'J', clientId: ids.client, linkProgramId: ids.job }, 403],
      ['jobs.update', { jobId: ids.job, patch: { ownerId: owner.userId } }, 403],
      ['jobs.create', { name: 'J', clientId: ids.client, ownerId: owner.userId }, 403],
      ['production.save', { jobId: ids.job, workDate: DAY, pmTaskId: ids.job, hours: '1' }, 403],
      ['production.save_many', { entries: [{ jobId: ids.job, workDate: DAY, pmTaskId: ids.job }] }, 403],
      ['materials.list', { clientId: ids.client }, 422],
      ['revenue.list', { siteId: ids.site }, 422],
      ['clients.create', { name: 'C', crmAccountItemId: ids.job }, 403],
      ['clients.update', { clientId: ids.client, patch: { coreCustomerId: ids.job } }, 403],
      ['sites.create', { name: 'S', timezone: 'America/Chicago', isDefault: true }, 403],
      ['sites.update', { siteId: ids.site, patch: { timezone: 'Europe/Paris' } }, 403],
      ['labor_classes.create', { name: 'L', isDefault: true }, 403],
      ['labor_classes.update', { laborClassId: ids.class, patch: { isDefault: true } }, 403],
      ['jobs.delete', { jobId: ids.job }, 404],
      ['production.delete', { ids: [ids.entry] }, 404],
      ['settings.update', { marginFloorBp: 1 }, 404],
      ['periods.close', {}, 404],
      ['roles.set', {}, 404],
      ['constructor', {}, 404],
      ['__proto__', {}, 404],
      ['jobs.update', { jobId: ids.job, patch: { dueDat: '2030-01-01' } }, 422],
      ['jobs.update', { jobId: ids.job, patch: { unitPrice: '9' } }, 422],
      ['jobs.create', { name: 'J' }, 422],
      ['costs.save', { costDate: 'soon', category: 'freight', amountCents: 1 }, 422],
    ];
    for (const [action, input, status] of refused)
      expect((await call('write', action, input)).status, `${action} ${JSON.stringify(input)}`).toBe(status);
    expect(
      (await call('write', 'jobs.update', { jobId: ids.job, patch: { dueDat: 'x' } })).error?.fields,
    ).toEqual({ 'patch.dueDat': 'This field is not known.' });
    expect((await call('write', 'jobs.create', '{not json')).status).toBe(422);
    expect(await snapshot()).toEqual(before);
    expect(
      (await events('write')).some((event) => event.action === '__proto__' || event.action === 'jobs.delete'),
    ).toBe(false);
  }, 60_000);

  it('a patch changes only what it names', async () => {
    const job = () =>
      org.query(
        `select to_jsonb(j) - 'po_number' - 'version' - 'updated_at' as row, po_number from pulse.jobs j where id = $1`,
        [ids.job],
      );
    const [before] = await job();
    await save('jobs.update', { jobId: ids.job, patch: { poNumber: 'PO-8' } });
    const [after] = await job();
    expect(after).toEqual({ ...before, po_number: 'PO-8' });
    const item = () =>
      org.query(
        `select to_jsonb(i) - 'name' - 'version' - 'updated_at' as row from pulse.items i where id = $1`,
        [ids.item],
      );
    const [itemBefore] = await item();
    await save('items.update', { itemId: ids.item, patch: { name: 'Big box' } });
    expect((await item())[0]).toEqual(itemBefore);
  });

  it('does not replace plan lines, plan notes or price notes, and needs a version for what is there', async () => {
    const job = await save('jobs.create', {
      name: 'Guarded',
      clientId: ids.client,
      plannedUnits: '10',
      unitPrice: '1',
    });
    const plan = (input: Input) => call('write', 'jobs.save_plan', { jobId: job.id, plan: 'quote', input });
    const first = await plan({ units: '10', revenueCents: 1000, note: 'As quoted' });
    expect(first.status).toBe(200);
    expect((await plan({ units: '11' })).status).toBe(409);
    expect((await plan({ units: '11', version: first.data.version, note: 'New words' })).status).toBe(403);
    const second = await plan({ units: '11', version: first.data.version });
    expect(second.data).toMatchObject({ units: '11.000', note: 'As quoted' });
    const lines = await plan({
      lines: [{ category: 'labor', amountCents: 500, description: 'Packing' }],
      version: second.data.version,
    });
    expect(lines.status).toBe(200);
    expect((await plan({ units: '12', version: lines.data.version })).status).toBe(403);
    expect((await plan({ lines: [], version: lines.data.version })).status).toBe(403);

    const price = (input: Input) =>
      call('write', 'jobs.set_price', { jobId: job.id, effectiveFrom: DAY, ...input });
    expect((await price({ unitPrice: '1.5', note: 'Spring deal' })).status).toBe(200);
    expect((await price({ unitPrice: '1.6' })).status).toBe(403);
    expect((await price({ unitPrice: '1.6', note: 'Other' })).status).toBe(403);
    expect((await price({ unitPrice: '1.6', note: 'Spring deal' })).status).toBe(200);

    const paid = { workDate: DAY, laborClassId: ids.class, paidHours: '12' };
    expect((await call('write', 'paid_hours.save', paid)).status).toBe(409);
    const [row] = await org.query<{ version: number }>(
      'select version from pulse.paid_hours where org_id = $1 and work_date = $2 and labor_class_id = $3',
      [org.orgId, DAY, ids.class],
    );
    expect((await call('write', 'paid_hours.save', { ...paid, version: row!.version })).status).toBe(200);
    // A production row that is there needs the version it was read with.
    expect(
      (
        await call('write', 'production.save', {
          jobId: ids.job,
          workDate: DAY,
          laborClassId: ids.class,
          hours: '9',
        })
      ).status,
    ).toBe(409);
  }, 60_000);

  it('an edit must say what it works out again, so nothing moves by leaving it out', async () => {
    const [cost] = (await call('read', 'costs.list', { jobId: ids.job })).data;
    const edit = {
      id: cost.id,
      version: cost.version,
      costDate: DAY,
      category: 'freight',
      amountCents: 5100,
    };
    expect((await call('write', 'costs.save', edit)).error?.fields).toEqual({
      jobId: expect.any(String),
      clientId: expect.any(String),
      siteId: expect.any(String),
    });
    expect((await call('write', 'costs.save_many', { entries: [edit] })).error?.message).toMatch(
      /^Entry 1: /,
    );
    expect((await save('costs.save', { ...edit, jobId: ids.job })).jobId).toBe(ids.job);
    const [fee] = (await call('read', 'revenue.list', { jobId: ids.job })).data;
    expect(
      (
        await call('write', 'revenue.save', {
          id: fee.id,
          version: fee.version,
          clientId: ids.client,
          revenueDate: DAY,
          kind: 'fee',
          amountCents: 1,
        })
      ).status,
    ).toBe(422);
    const [service] = (await call('read', 'service_entries.list', { jobId: ids.job })).data;
    expect(
      (
        await call('write', 'service_entries.save', {
          id: service.id,
          version: service.version,
          vasServiceId: ids.service,
          jobId: ids.job,
          workDate: DAY,
          quantity: '11',
        })
      ).error?.fields,
    ).toEqual({ hours: expect.any(String), materialCents: expect.any(String) });
  });

  it('lists archived jobs only when asked', async () => {
    const job = await save('jobs.create', { name: 'Old', number: 'OLD-1', clientId: ids.client });
    await save('jobs.archive', { jobId: job.id });
    const numbers = async (input: Input) =>
      (await call('read', 'jobs.list', input)).data.map((row: { number: string }) => row.number);
    expect(await numbers({ tab: 'all' })).not.toContain('OLD-1');
    expect(await numbers({ tab: 'all', includeArchived: true })).toContain('OLD-1');
  });

  it('an import adds, and changes nothing that is there', async () => {
    const before = await snapshot();
    const batch = await save('imports.create', {
      stream: 'clients',
      headers: ['client_code', 'name', 'phone'],
    });
    const [client] = await org.query<{ code: string }>('select code from pulse.clients where id = $1', [
      ids.client,
    ]);
    await save('imports.add_rows', {
      batchId: batch.id,
      rows: [
        { n: 2, cells: [client!.code, 'Acme Frames', '555 9999'] },
        { n: 3, cells: ['NEWC', 'New client', ''] },
      ],
      done: true,
    });
    expect((await save('imports.check', { batchId: batch.id })).counts).toMatchObject({
      update: 1,
      create: 1,
    });
    for (const dry of [true, false])
      expect((await call('write', 'imports.commit', { batchId: batch.id }, { dry })).error?.message).toMatch(
        /only import new rows/,
      );
    await save('imports.discard', { batchId: batch.id });
    expect(await snapshot()).toEqual(before);
  });

  it('an import makes the records a file names only when told to', async () => {
    const batch = await save('imports.create', {
      stream: 'jobs',
      headers: ['job_number', 'name', 'client_code', 'owner_email'],
    });
    await save('imports.add_rows', {
      batchId: batch.id,
      rows: [{ n: 2, cells: ['IMP-1', 'Imported job', 'NOSUCH', 'x@x.test'] }],
      done: true,
    });
    expect((await call('write', 'imports.check', { batchId: batch.id })).status).toBe(403);
    const mapping = ['job_number', 'name', 'client_code', null];
    expect((await save('imports.check', { batchId: batch.id, mapping })).counts).toMatchObject({
      error: 1,
      create: 0,
    });
    expect(
      (await save('imports.check', { batchId: batch.id, mapping, options: { createMissing: true } })).counts,
    ).toMatchObject({ error: 0, create: 1 });
    await save('imports.discard', { batchId: batch.id });
  });

  it('opening an import clears old unfinished files of tokens, never of people', async () => {
    const add = async (fileName: string | null) =>
      (
        await org.query<{ id: string }>(
          `insert into pulse.import_batches (org_id, stream, file_name, status, header, created_by, created_at) values ($1, 'clients', $2, 'checked', '["client_code"]'::jsonb, $3, now() - interval '3 days') returning id`,
          [org.orgId, fileName, owner.userId],
        )
      )[0]!.id;
    const [unnamed, theirs, ours] = [await add(null), await add('clients.csv'), await add('API token: old')];
    const opened = await save('imports.create', { stream: 'clients', headers: ['client_code', 'name'] });
    const left = (
      await org.query<{ id: string }>('select id from pulse.import_batches where id = any($1::uuid[])', [
        [unnamed, theirs, ours],
      ])
    ).map((row) => row.id);
    expect(left.sort()).toEqual([unnamed, theirs].sort());
    await save('imports.discard', { batchId: opened.id });
    await org.query('delete from pulse.import_batches where id = any($1::uuid[])', [[unnamed, theirs]]);
  });

  it('works only on imports a token opened, and never links through one', async () => {
    const { createImportBatch } = await import('@/server/domain');
    const { batch: mine } = await createImportBatch(owner, {
      stream: 'clients',
      fileName: 'clients.csv',
      headers: ['client_code', 'name'],
    });
    for (const action of ['imports.get', 'imports.rows'])
      expect((await call('write', action, { batchId: mine.id })).status, action).toBe(404);
    for (const action of ['imports.check', 'imports.commit', 'imports.undo', 'imports.discard'])
      expect((await call('write', action, { batchId: mine.id })).status, action).toBe(404);
    expect((await call('write', 'imports.add_rows', { batchId: mine.id, rows: [], done: true })).status).toBe(
      404,
    );
    expect(
      (await call('write', 'imports.create', { stream: 'time_punches', headers: ['name'] })).status,
    ).toBe(422);
    expect(
      (await call('viewer', 'imports.create', { stream: 'clients', headers: ['client_code', 'name'] }))
        .status,
    ).toBe(403);

    const batch = await save('imports.create', {
      stream: 'jobs',
      headers: ['job_number', 'name', 'client_code', 'wms_work_order'],
    });
    expect(batch.fileName).toBe('API token: jobs');
    await save('imports.add_rows', {
      batchId: batch.id,
      rows: [{ n: 2, cells: ['J-9', 'Imported', 'ACME', 'WO-1'] }],
      done: true,
    });
    expect((await call('write', 'imports.check', { batchId: batch.id })).error?.message).toMatch(
      /links to other apps/,
    );
    expect(
      (
        await call('write', 'imports.check', {
          batchId: batch.id,
          mapping: ['job_number', 'name', 'client_code', 'crm_deal_id'],
        })
      ).status,
    ).toBe(403);
    expect((await call('write', 'imports.commit', { batchId: batch.id })).status).toBe(403);
    await save('imports.check', { batchId: batch.id, mapping: ['job_number', 'name', 'client_code', null] });
    await save('imports.discard', { batchId: batch.id });
  }, 60_000);

  it('respects a closed month', async () => {
    const month = `${dayAgo(400).slice(0, 7)}-01`;
    await org.query(`insert into pulse.periods (org_id, period_month, status) values ($1, $2, 'closed')`, [
      org.orgId,
      month,
    ]);
    const reply = await call('write', 'costs.save', {
      costDate: month,
      category: 'freight',
      amountCents: 100,
    });
    expect(reply).toMatchObject({ status: 409, error: { code: 'CONFLICT' } });
  });

  it('takes tokens only: no cookie, no CRM token, no bare request', async () => {
    const attempts: Record<string, string>[] = [
      {},
      { cookie: 'kitstak.session_token=abc' },
      { authorization: 'Bearer ks_live_abcdefghijklmnopqrstuvwxyz' },
    ];
    for (const headers of attempts) {
      const response = await endpoint.runAgentAction(
        new Request('http://localhost:3500/api/v1/agent/jobs.list', { method: 'POST', headers, body: '{}' }),
        'jobs.list',
      );
      expect(response.status).toBe(401);
    }
  });

  it('commits a write and its log line together, or neither', async () => {
    const before = await snapshot();
    eventLog.broken = true;
    const reply = await call('write', 'clients.create', { name: 'Unlogged' });
    eventLog.broken = false;
    expect(reply.status).toBe(500);
    expect(await snapshot()).toEqual(before);
  });

  it('undoes the whole batch when one entry is wrong', async () => {
    const before = await snapshot();
    const reply = await call('write', 'costs.save_many', {
      entries: [
        { costDate: DAY, category: 'freight', amountCents: 1 },
        { jobId: ids.theirJob, costDate: DAY, category: 'freight', amountCents: 1 },
      ],
    });
    expect(reply.status).toBe(404);
    expect(await snapshot()).toEqual(before);
  });

  it('T-08 route status manifest for pulse agent tokens', async () => {
    const manifest = [
      ['read', 'jobs.list', 200],
      ['crm', 'jobs.list', 403],
      ['viewer', 'labor_rates.list', 403],
    ] as const;
    for (const [key, action, status] of manifest) {
      const reply = await call(key, action, {});
      expect(reply.status, key + ' ' + action).toBe(status);
      if (status !== 200) expect(reply.data).toBeUndefined();
    }
  });

  it('a revoked token, and an owner who must change their password, stop at once', async () => {
    await makeToken('gone', owner, ['pulse:write']);
    expect((await call('gone', 'jobs.list')).status).toBe(200);
    await scope.asSystem('test: revoke a token', () =>
      revokeApiToken(database.db, {
        orgId: owner.orgId,
        tokenId: tokens.gone!.id,
        actorId: owner.userId,
        actorIsManager: false,
      }),
    );
    expect((await call('gone', 'jobs.list')).status).toBe(401);

    await org.query(
      `insert into core.account (id, account_id, provider_id, user_id, password, created_at, updated_at) values (gen_random_uuid(), $1::text, 'credential', $1::uuid, 'hash-x', now(), now())`,
      [owner.userId],
    );
    await org.query(
      `insert into core.password_change_required (user_id, credential_hash) values ($1, 'hash-x')`,
      [owner.userId],
    );
    expect((await call('write', 'jobs.list')).status).toBe(403);
    await org.query('delete from core.password_change_required where user_id = $1', [owner.userId]);
    expect((await call('write', 'jobs.list')).status).toBe(200);
  });

  it('rechecks Core assignments and active membership on every read and write with the same token', async () => {
    const { createClient } = await import('@/server/domain');
    const fixture = await createClient(owner, { name: 'Pulse agent read fixture' });
    const agent = await org.member('admin', 'Pulse Token Admin');
    const params = [agent.orgId, agent.userId];
    // Keep both legacy grants intact. Neither may substitute for a missing Core assignment.
    await org.query(
      "insert into pulse.member_roles(org_id,user_id,role,sees_money) values($1,$2,'admin',true)",
      params,
    );
    const grant = () =>
      org.query(
        "insert into core.member_roles(org_id,user_id,app,template,scopes) values($1,$2,'pulse','pulse.admin','{}')",
        params,
      );
    const revoke = () =>
      org.query(
        "delete from core.member_roles where org_id=$1 and user_id=$2 and app='pulse' returning template",
        params,
      );
    const membership = (role: string) =>
      org.query('update core.member set role=$3 where organization_id=$1 and user_id=$2 returning role', [
        ...params,
        role,
      ]);
    const probe = async (name: string, status: 200 | 401 | 403, token = 'live') => {
      const read = await call(token, 'clients.list', { q: fixture.name });
      const write = await call(token, 'clients.create', { name });
      for (const reply of [read, write]) {
        expect(reply.status, name).toBe(status);
        if (status !== 200) {
          expect(reply.error?.code).toBe(status === 401 ? 'UNAUTHENTICATED' : 'FORBIDDEN');
          expect(reply.data).toBeUndefined();
        }
      }
      if (status === 200) expect(read.data).toEqual([expect.objectContaining({ id: fixture.id })]);
      const rows = await org.query('select id from pulse.clients where org_id=$1 and name=$2', [
        agent.orgId,
        name,
      ]);
      expect(rows).toEqual(status === 200 ? [{ id: write.data.id }] : []);
    };
    await makeToken('live', agent, ['pulse:write']);
    await org.query(
      "insert into core.member_roles(org_id,user_id,app,template,scopes) values($1,$2,'pulse','pulse.owner','{}')",
      [owner.orgId, owner.userId],
    );
    await org.query("insert into core.role_cutover(org_id,app) values($1,'pulse')", [agent.orgId]);
    const previous = process.env.KITSTAK_CORE_ROLE_APPS;
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'pulse');
    try {
      await grant();
      await probe('Initial assignment', 200);
      expect(await revoke()).toEqual([{ template: 'pulse.admin' }]);
      await probe('Revoked assignment', 403);
      await grant();
      await probe('Restored assignment', 200);
      expect(await membership('deactivated:admin')).toEqual([{ role: 'deactivated:admin' }]);
      await probe('Deactivated membership', 401);
      expect(await membership('admin')).toEqual([{ role: 'admin' }]);
      // Migration 0012 permanently revokes the old token, even after reactivation.
      await probe('Reactivated with old token', 401);
      expect(
        await org.query('select revoked_at is not null as revoked from core.api_tokens where id=$1', [
          tokens.live!.id,
        ]),
      ).toEqual([{ revoked: true }]);
      await makeToken('replacement', agent, ['pulse:write']);
      await probe('Restored membership', 200, 'replacement');
    } finally {
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', previous);
      await org.query("delete from core.role_cutover where org_id=$1 and app='pulse'", [agent.orgId]);
      await revoke();
      await org.query("delete from core.member_roles where org_id=$1 and user_id=$2 and app='pulse'", [
        owner.orgId,
        owner.userId,
      ]);
    }
  }, 120_000);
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
            expect(output.inside).toBe('pulse_app');
            expect(await asLoginRole(tx, DB_GUARD_ROLE, name)).not.toBe('pulse_app');
            expect(await name()).toBe('pulse_app');
          },
        },
      ),
    );
    expect(seen.outside).not.toBe('pulse_app');
    expect(currentUnitOfWork()).toBeNull();
  });

  it('a nested transaction is a savepoint of it, and a dry run leaves nothing', async () => {
    const add = (name: string) =>
      db.execute(
        sql`insert into pulse.sites (org_id, code, name, timezone) values (${org.orgId}::uuid, ${name}, ${name}, 'UTC')`,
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
          return (
            (await db.execute(sql`select count(*)::int as n from pulse.sites`)).rows[0] as { n: number }
          ).n;
        },
        { dryRun: true, beforeCommit: async () => undefined },
      ),
    );
    expect(seen).toBe(2);
    expect(await org.query('select 1 from pulse.sites where org_id = $1', [org.orgId])).toEqual([]);
  });

  it('cannot see or write another workspace', async () => {
    const otherOrg = await createTestOrg('agent-unit-other');
    const attempt = withOrg(org.orgId, () =>
      runUnitOfWork(
        getDb(),
        () =>
          db.execute(
            sql`insert into pulse.sites (org_id, code, name, timezone) values (${otherOrg.orgId}::uuid, 'X', 'X', 'UTC')`,
          ),
        { dryRun: false, beforeCommit: async () => undefined },
      ),
    );
    await expect(attempt).rejects.toThrow();
    expect(dbGuardRefusals(true).join()).toContain('row-level security');
    expect(await otherOrg.query('select 1 from pulse.sites where org_id = $1', [otherOrg.orgId])).toEqual([]);
    await otherOrg.destroy();
  }, 60_000);
});
