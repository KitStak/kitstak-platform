/**
 * The agent endpoint against the live database with the database guard on (docs/integration/
 * AGENT_WRITE_API.md section 6), in throwaway orgs: every allowlisted write as a dry run (leaves
 * nothing) and then for real (changes something, one event row), scope and role, other orgs, and what
 * a token may not do.
 */
import { createApiToken, revokeApiToken } from '@kitstak/db/api-tokens';
import { clearEntitlementsCache } from '@kitstak/entitlements';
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

const DAY = '2026-12-01';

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
    const request = new Request(`http://localhost:3700/api/v1/agent/${action}`, {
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

  const versionOf = async (table: string, id: string) =>
    (await org.query<{ version: number }>(`select version from ledger.${table} where id = $1`, [id]))[0]!
      .version;
  const vendorVersion = async (id: string) =>
    (await org.query<{ version: number }>('select version from core.vendors where id = $1', [id]))[0]!
      .version;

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
         where column_name = 'org_id' and (table_schema in ('ledger', 'crew', 'pulse') or (table_schema = 'core' and table_name in ('vendors', 'customers')))
           and (table_schema, table_name) in (select schemaname, tablename from pg_tables)
         order by 1`,
      )
    ).map((row) => row.name);
    await makeToken('write', owner, ['ledger:write']);
    await makeToken('read', owner, ['ledger:read']);
    await makeToken('viewer', viewer, ['ledger:write']);
    await makeToken('crm', owner, ['crm:write', 'projects:write', 'pulse:write', 'crew:write']);
    await makeToken('stranger', stranger, ['ledger:write']);
    const { ensureLedgerSetup } = await import('@/server/domain/setup');
    const { createCustomer } = await import('@/server/domain/customers');
    await ensureLedgerSetup(org.orgId);
    await ensureLedgerSetup(other.orgId);
    const account = async (ctx: DomainContext, key: string) =>
      (
        await org.query<{ id: string }>(
          'select id from ledger.accounts where org_id = $1 and system_key = $2',
          [ctx.orgId, key],
        )
      )[0]!.id;
    ids.salesTax = await account(owner, 'sales_tax');
    ids.revenue = (
      await org.query<{ id: string }>(
        `select id from ledger.accounts where org_id = $1 and type = 'revenue' order by number limit 1`,
        [org.orgId],
      )
    )[0]!.id;
    ids.theirCustomer = await createCustomer(stranger, {
      code: 'THEIRS',
      name: 'Theirs',
      phone: null,
      billingContactName: null,
      billingEmails: [],
      billingAddress: null,
      termsId: null,
      defaultTaxRateId: null,
      taxExempt: false,
      exemptionNote: null,
      remindersEnabled: true,
      notes: null,
    });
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
        action: 'accounts.create',
        input: () => ({ number: '4999', name: 'Kitting income', type: 'revenue', subtype: 'revenue' }),
        keep: (data) => (ids.account = data.id),
      },
      {
        action: 'accounts.update',
        input: async () => ({
          id: ids.account,
          version: await versionOf('accounts', ids.account!),
          patch: { name: 'Kitting revenue' },
        }),
      },
      {
        action: 'tax_rates.create',
        input: () => ({ name: 'Pulaski', ratePct: '8.25' }),
        keep: (data) => (ids.tax = data.id),
      },
      {
        action: 'tax_rates.update',
        input: async () => ({
          id: ids.tax,
          version: await versionOf('tax_rates', ids.tax!),
          patch: { agency: 'State' },
        }),
      },
      {
        action: 'terms.create',
        input: () => ({ name: 'Net 50', kind: 'net_days', days: 50 }),
        keep: (data) => (ids.terms = data.id),
      },
      {
        action: 'terms.update',
        input: async () => ({
          id: ids.terms,
          version: await versionOf('terms', ids.terms!),
          patch: { name: 'Net fifty' },
        }),
      },
      {
        action: 'items.create',
        input: () => ({
          code: 'KIT',
          name: 'Kitting',
          defaultPrice: '1.2500',
          accountId: ids.account,
          taxRateId: ids.tax,
        }),
        keep: (data) => (ids.item = data.id),
      },
      {
        action: 'items.update',
        input: async () => ({
          id: ids.item,
          version: await versionOf('items', ids.item!),
          patch: { defaultPrice: '1.5' },
        }),
      },
      {
        action: 'customers.create',
        input: () => ({
          code: 'ACME',
          name: 'Acme Frames',
          billingEmails: ['ap@acme.example'],
          taxExempt: false,
          remindersEnabled: true,
          notes: 'Pays on Fridays',
          termsId: ids.terms,
        }),
        keep: (data) => (ids.customer = data.id),
      },
      {
        action: 'customers.update',
        input: () => ({ id: ids.customer, version: 1, patch: { billingContactName: 'Pat Payables' } }),
      },
      {
        action: 'customers.update_many',
        input: () => ({
          entries: [
            {
              id: ids.customer,
              version: 2,
              patch: { billingAddress: { line1: '1 Main St', city: 'Little Rock' } },
            },
          ],
        }),
      },
      {
        action: 'vendors.create',
        input: () => ({
          name: 'Box Supply',
          kinds: ['supplier'],
          tracks1099: false,
          w9OnFile: false,
          notes: 'Ask for Bo',
        }),
        keep: (data) => (ids.vendor = data.id),
      },
      {
        action: 'vendors.update',
        input: async () => ({
          id: ids.vendor,
          version: await vendorVersion(ids.vendor!),
          patch: { phone: '555-0100' },
        }),
      },
      {
        action: 'invoices.create_draft',
        input: () => ({
          customerId: ids.customer,
          issueDate: DAY,
          poNumber: 'PO-7',
          lines: [
            {
              itemId: ids.item,
              description: 'Kitting',
              quantity: '100',
              unitPrice: '1.5',
              taxRateId: ids.tax,
            },
          ],
        }),
        keep: (data) => (ids.draft = data.id),
      },
      {
        action: 'imports.check',
        input: () => ({
          stream: 'customers',
          headers: ['customer_code', 'name'],
          rows: [
            ['BETA', 'Beta Goods'],
            ['GAMMA', 'Gamma Foods'],
          ],
        }),
        keep: (data) => (ids.batch = data.id),
      },
      { action: 'imports.commit', input: () => ({ batchId: ids.batch }) },
      {
        action: 'imports.check',
        input: () => ({ stream: 'vendors', name: 'Second file', headers: ['name'], rows: [['Tape Co']] }),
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
    // Ids only: no names, emails, notes or amounts.
    const text = JSON.stringify(logged.map((event) => event.target));
    for (const word of [
      'Acme',
      'ap@acme.example',
      'Fridays',
      'Pat',
      'Box Supply',
      'PO-7',
      '8.25',
      'BETA',
      'Kitting',
    ])
      expect(text).not.toContain(word);
    expect(
      logged.find((event) => event.action === 'invoices.create_draft' && !event.dry_run)?.target,
    ).toMatchObject({ ids: expect.arrayContaining([ids.draft]) });

    const writes = Object.entries(allowlist.AGENT_ACTIONS).flatMap(([name, action]) =>
      action.level === 'write' ? [name] : [],
    );
    expect(writes.filter((name) => !steps.some((step) => step.action === name))).toEqual([]);
    // Nothing was posted and nothing was sent.
    expect(await org.query('select 1 from ledger.journal_entries where org_id = $1', [org.orgId])).toEqual(
      [],
    );
    expect(await org.query('select 1 from ledger.emails where org_id = $1', [org.orgId])).toEqual([]);
    expect(
      await org.query(
        `select 1 from ledger.invoices where org_id = $1 and (status <> 'draft' or number is not null)`,
        [org.orgId],
      ),
    ).toEqual([]);
  }, 240_000);

  it('a draft is worked out by Ledger and stays a draft', async () => {
    const draft = (await call('read', 'invoices.get', { ref: ids.draft })).data;
    expect(draft).toMatchObject({
      status: 'draft',
      number: null,
      subtotalCents: '15000',
      taxCents: '1238',
      totalCents: '16238',
      poNumber: 'PO-7',
      dueDate: '2027-01-20',
    });
    expect(draft.lines).toHaveLength(1);
    expect(draft).not.toHaveProperty('shop');
    expect(draft).not.toHaveProperty('emails');
    expect(draft).not.toHaveProperty('timeline');
  });

  it('a token write is the person it belongs to in the activity log', async () => {
    const [row] = await org.query<{ actor_id: string; actor_kind: string }>(
      `select actor_id, actor_kind from ledger.activity where org_id = $1 and verb = 'customer.created' and entity_id = $2`,
      [org.orgId, ids.customer],
    );
    expect(row).toEqual({ actor_id: owner.userId, actor_kind: 'user' });
  });

  it('answers every read with a read token, and logs none of them', async () => {
    const reads: [string, Input][] = [
      ['accounts.list', {}],
      ['items.list', { archived: false }],
      ['tax_rates.list', {}],
      ['terms.list', {}],
      ['customers.list', {}],
      ['customers.get', { id: ids.customer }],
      ['vendors.list', {}],
      ['vendors.get', { id: ids.vendor }],
      ['invoices.list', { tab: 'drafts' }],
      ['invoices.get', { ref: ids.draft }],
      ['journal.list', {}],
      ['reports.trial_balance', {}],
      ['imports.template', { stream: 'items' }],
      ['imports.get', { batchId: ids.batch }],
      ['imports.rows', { batchId: ids.batch, action: 'all' }],
    ];
    const answers: Record<string, Reply> = {};
    for (const [action, input] of reads) {
      answers[action] = await call('read', action, input);
      expect(answers[action]!.status, `${action} ${JSON.stringify(answers[action]!.error)}`).toBe(200);
    }
    expect((await call('read', 'journal.get', { ref: 'JE-1' })).status).toBe(404);
    expect([...reads.map(([action]) => action), 'journal.get'].sort()).toEqual(
      Object.entries(allowlist.AGENT_ACTIONS)
        .flatMap(([name, action]) => (action.level === 'read' ? [name] : []))
        .sort(),
    );
    expect(answers['invoices.list']!.data.rows).toHaveLength(1);
    expect(answers['imports.rows']!.data).toMatchObject({ total: 2 });
    expect(await events('read')).toEqual([]);
  }, 60_000);

  it('a patch changes only what it names, and activity keeps what was there', async () => {
    const profile = async () =>
      (
        await org.query(
          `select to_jsonb(p) - 'notes' - 'version' - 'updated_at' as row from ledger.customer_profiles p where customer_id = $1`,
          [ids.customer],
        )
      )[0];
    const shared = async () =>
      (await org.query('select to_jsonb(c) as row from core.customers c where id = $1', [ids.customer]))[0];
    const [before, sharedBefore] = [await profile(), await shared()];
    await save('customers.update', { id: ids.customer, version: 3, patch: { notes: 'Pays on Mondays' } });
    expect(await profile()).toEqual(before);
    expect(await shared()).toEqual(sharedBefore);
    const [log] = await org.query<{ before: Record<string, unknown> }>(
      `select before from ledger.activity where entity_id = $1 and verb = 'customer.updated' order by created_at desc limit 1`,
      [ids.customer],
    );
    expect(log!.before).toMatchObject({
      notes: 'Pays on Fridays',
      billingContactName: 'Pat Payables',
      billingEmails: ['ap@acme.example'],
    });

    for (const [action, table, id, patch, column] of [
      ['items.update', 'items', ids.item, { name: 'Kits' }, 'name'],
      ['tax_rates.update', 'tax_rates', ids.tax, { name: 'County' }, 'name'],
      ['terms.update', 'terms', ids.terms, { days: 40 }, 'days'],
      ['accounts.update', 'accounts', ids.account, { description: 'Work' }, 'description'],
    ] as const) {
      const row = async () =>
        (
          await org.query(
            `select to_jsonb(t) - '${column}' - 'version' - 'updated_at' as row from ledger.${table} t where id = $1`,
            [id],
          )
        )[0];
      const rowBefore = await row();
      await save(action, { id, version: await versionOf(table, id!), patch });
      expect(await row(), action).toEqual(rowBefore);
    }
    const vendor = async () =>
      (
        await org.query(
          `select to_jsonb(v) - 'email' - 'version' - 'updated_at' as row from core.vendors v where id = $1`,
          [ids.vendor],
        )
      )[0];
    const vendorBefore = await vendor();
    await save('vendors.update', {
      id: ids.vendor,
      version: await vendorVersion(ids.vendor!),
      patch: { email: 'bo@box.example' },
    });
    expect(await vendor()).toEqual(vendorBefore);
    // A stale version is refused.
    expect(
      (await call('write', 'customers.update', { id: ids.customer, version: 1, patch: { notes: 'x' } }))
        .status,
    ).toBe(409);
    expect(
      (await call('write', 'items.update', { id: ids.item, version: 0, patch: { name: 'x' } })).status,
    ).toBe(409);
  }, 60_000);

  it('describes the token and what it may run', async () => {
    const ask = async (key: string) => {
      const response = await endpoint.describeAgent(
        new Request('http://localhost:3700/api/v1/agent', {
          headers: { authorization: `Bearer ${tokens[key]!.token}` },
        }),
      );
      return { status: response.status, ...((await response.json()) as { data: Record<string, unknown> }) };
    };
    const write = await ask('write');
    expect(write.data).toMatchObject({
      app: 'ledger',
      org: { id: org.orgId },
      role: 'owner',
      scopes: ['ledger:read', 'ledger:write'],
    });
    expect(write.data.actions).toContain('customers.create');
    expect((await ask('read')).data.actions).not.toContain('customers.create');
    expect((await ask('crm')).status).toBe(403);
    expect(JSON.stringify(write)).not.toContain(tokens.write!.token);
  });

  it('needs the scope and the role, and logs the refusals', async () => {
    const input = { name: 'Nope', kinds: [], tracks1099: false, w9OnFile: false };
    expect((await call('read', 'vendors.create', input)).error?.message).toBe(
      'This token cannot change Ledger data.',
    );
    expect((await call('crm', 'vendors.create', input)).status).toBe(403);
    expect((await call('crm', 'invoices.list')).status).toBe(403);
    expect((await call('viewer', 'vendors.create', input)).status).toBe(403);
    for (const action of [
      'invoices.list',
      'customers.list',
      'journal.list',
      'reports.trial_balance',
      'accounts.list',
    ])
      expect((await call('viewer', action)).status, action).toBe(403);
    expect(await events('viewer')).toMatchObject([
      { action: 'vendors.create', ok: false, error_code: 'FORBIDDEN', dry_run: false },
    ]);
  });

  it('answers only organizations with Ledger in their plan', async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', 'false');
    vi.stubEnv('NODE_ENV', 'production');
    try {
      const locked = await call('write', 'customers.list');
      await org.query(
        `insert into core.entitlements (org_id, module, status, source) values ($1, 'ledger', 'active', 'manual')`,
        [org.orgId],
      );
      clearEntitlementsCache(org.orgId);
      const open = await call('write', 'customers.list');
      expect([locked.status, open.status]).toEqual([402, 200]);
    } finally {
      await org.query(`delete from core.entitlements where org_id = $1 and module = 'ledger'`, [org.orgId]);
      clearEntitlementsCache(org.orgId);
      vi.stubEnv('NODE_ENV', 'test');
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    }
  });

  it('makes the defaults of an organization whose first Ledger call comes from a token', async () => {
    const setUp = async (orgId: string) =>
      (
        await org.query<{ settings: number; accounts: number }>(
          `select (select count(*)::int from ledger.settings where org_id = $1) as settings,
                  (select count(*)::int from ledger.accounts where org_id = $1) as accounts`,
          [orgId],
        )
      )[0];
    const fresh = [await createTestOrg('agent-first-read'), await createTestOrg('agent-first-write')];
    try {
      await makeToken('firstRead', await fresh[0]!.member('owner'), ['ledger:read']);
      await makeToken('firstWrite', await fresh[1]!.member('owner'), ['ledger:write']);
      expect(await setUp(fresh[0]!.orgId)).toEqual({ settings: 0, accounts: 0 });
      const [read, again, write] = await Promise.all([
        call('firstRead', 'customers.list'),
        call('firstRead', 'customers.list'),
        call('firstWrite', 'vendors.create', {
          name: 'First Supply',
          kinds: ['supplier'],
          tracks1099: false,
          w9OnFile: false,
          notes: null,
        }),
      ]);
      expect([read.status, again.status, write.status]).toEqual([200, 200, 200]);
      expect(await setUp(fresh[0]!.orgId)).toEqual({ settings: 1, accounts: 46 });
      expect(await setUp(fresh[1]!.orgId)).toEqual({ settings: 1, accounts: 46 });
    } finally {
      for (const made of fresh) await made.destroy();
    }
  });

  it('never reaches another organization, not even by id', async () => {
    expect((await call('write', 'customers.get', { id: ids.theirCustomer })).status).toBe(404);
    expect(
      (
        await call('write', 'customers.update', {
          id: ids.theirCustomer,
          version: 1,
          patch: { notes: 'Mine' },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await call('write', 'invoices.create_draft', {
          customerId: ids.theirCustomer,
          issueDate: DAY,
          lines: [],
        })
      ).status,
    ).toBeGreaterThanOrEqual(404);
    const patched: [string, string][] = [
      ['items', ids.item!],
      ['tax_rates', ids.tax!],
      ['terms', ids.terms!],
      ['accounts', ids.account!],
      ['vendors', ids.vendor!],
    ];
    for (const [kind, id] of patched)
      expect(
        (await call('stranger', `${kind}.update`, { id, version: 1, patch: { name: 'X' } })).status,
        kind,
      ).toBe(404);
    expect((await call('stranger', 'invoices.get', { ref: ids.draft })).status).toBe(404);
    expect((await call('stranger', 'imports.get', { batchId: ids.batch })).status).toBe(404);
    // Also a person of the other organization, acting with a token of this one.
    await org.query(
      'insert into core.member (id, organization_id, user_id, role, created_at) values (gen_random_uuid(), $1, $2, $3, now())',
      [other.orgId, owner.userId, 'owner'],
    );
    expect((await call('write', 'customers.get', { id: ids.theirCustomer })).status).toBe(404);
    expect(JSON.stringify((await call('write', 'customers.list')).data)).not.toContain('Theirs');
  });

  it('refuses what moves other apps, defaults, posting, unknown actions and misspelled fields', async () => {
    const before = await snapshot();
    const lines = [{ description: 'x', quantity: '1', unitPrice: '1' }];
    const refused: [string, Input, number][] = [
      ['customers.update', { id: ids.customer, version: 4, patch: { name: 'Other' } }, 422],
      ['customers.update', { id: ids.customer, version: 4, patch: { phone: '1' } }, 422],
      ['customers.update', { id: ids.customer, version: 4, patch: { code: 'X' } }, 422],
      ['customers.update', { id: ids.customer, version: 4, patch: { note: 'X' } }, 422],
      ['vendors.create', { name: 'V', kinds: ['temp_agency'], tracks1099: false, w9OnFile: false }, 403],
      ['vendors.update', { id: ids.vendor, version: 1, patch: { kinds: [] } }, 422],
      [
        'accounts.create',
        { number: '9', name: 'A', type: 'expense', subtype: 'expense', pulseCostCategory: 'freight' },
        403,
      ],
      ['accounts.update', { id: ids.account, version: 9, patch: { type: 'expense' } }, 422],
      ['accounts.update', { id: ids.account, version: 9, patch: { pulseCostCategory: 'freight' } }, 422],
      [
        'invoices.create_draft',
        { customerId: ids.customer, issueDate: DAY, lines, kind: 'credit_note' },
        422,
      ],
      ['invoices.send', { id: ids.draft, email: true }, 404],
      ['invoices.update_draft', { id: ids.draft }, 404],
      ['invoices.delete', { id: ids.draft }, 404],
      ['invoices.void', { id: ids.draft, reason: 'no' }, 404],
      ['journal.post', {}, 404],
      ['terms.set_default', { id: ids.terms }, 404],
      ['roles.set', {}, 404],
      ['constructor', {}, 404],
      ['__proto__', {}, 404],
    ];
    for (const [action, input, status] of refused) {
      const reply = await call('write', action, input);
      expect(reply.status, `${action} ${JSON.stringify(input)} ${JSON.stringify(reply.error)}`).toBe(status);
    }
    expect((await call('write', 'customers.create', '{not json')).status).toBe(422);
    expect(await snapshot()).toEqual(before);
    expect(
      (await events('write')).some(
        (event) => event.action === '__proto__' || event.action === 'invoices.send',
      ),
    ).toBe(false);
  }, 60_000);

  it('where invoices go is for a person to change once one was sent', async () => {
    const { sendInvoice } = await import('@/server/domain/invoice-posting');
    const customer = await save('customers.create', {
      code: 'SENT',
      name: 'Sent Co',
      billingEmails: ['ap@sent.example'],
      taxExempt: false,
      remindersEnabled: false,
    });
    const draft = await save('invoices.create_draft', {
      customerId: customer.id,
      issueDate: DAY,
      lines: [{ description: 'Work', quantity: '1', unitPrice: '10', accountId: ids.revenue }],
    });
    expect(
      (
        await save('customers.update', {
          id: customer.id,
          version: 1,
          patch: { billingEmails: ['ap2@sent.example'] },
        })
      ).billingEmails,
    ).toEqual(['ap2@sent.example']);
    await scope.withOrg(org.orgId, () => sendInvoice(owner, draft.id, { email: false, version: null }));
    expect(
      (
        await call('write', 'customers.update', {
          id: customer.id,
          version: 2,
          patch: { billingEmails: ['evil@x.example'] },
        })
      ).error?.message,
    ).toMatch(/cannot change where their invoices go/);
    // The same list in another order or case is no change.
    expect(
      (
        await call('write', 'customers.update', {
          id: customer.id,
          version: 2,
          patch: { billingEmails: ['AP2@sent.example'], notes: 'ok' },
        })
      ).status,
    ).toBe(200);
  });

  it('a vendor another app uses keeps its shared fields', async () => {
    await org.query(`update core.vendors set kinds = '{supplier,temp_agency}' where id = $1`, [ids.vendor]);
    const version = await vendorVersion(ids.vendor!);
    for (const patch of [
      { name: 'Mine' },
      { email: null },
      { phone: null },
      { address: null },
      { notes: null },
    ]) {
      expect(
        (await call('write', 'vendors.update', { id: ids.vendor, version, patch })).error?.message,
        JSON.stringify(patch),
      ).toMatch(/Another app uses this vendor/);
    }
    const done = await save('vendors.update', { id: ids.vendor, version, patch: { tracks1099: true } });
    expect(done).toMatchObject({ tracks1099: true, kinds: ['supplier', 'temp_agency'] });
  });

  it('an import adds, and changes nothing that is there', async () => {
    const before = await snapshot();
    const batch = await save('imports.check', {
      stream: 'customers',
      headers: ['customer_code', 'name', 'notes'],
      rows: [
        ['ACME', 'Acme Frames', 'Changed'],
        ['NEWC', 'New client', ''],
      ],
    });
    expect(batch.counts).toMatchObject({ update: 1, create: 1 });
    for (const dry of [true, false])
      expect(
        (await call('write', 'imports.commit', { batchId: batch.id, skipBadRows: true }, { dry })).error
          ?.message,
      ).toMatch(/only import new records/);
    await save('imports.discard', { batchId: batch.id });
    const after = await snapshot();
    // The activity log says the file was checked and thrown away; everything else is as it was.
    expect({ ...after, 'ledger.activity': null }).toEqual({ ...before, 'ledger.activity': null });
    for (const word of ['Temp agency', 'Staffing agency', 'supplier; staffing']) {
      expect(
        (
          await call('write', 'imports.check', {
            stream: 'vendors',
            headers: ['name', 'kinds'],
            rows: [['T', word]],
          })
        ).error?.message,
        word,
      ).toMatch(/Add it in Crew/);
    }
    expect(
      (
        await call('write', 'imports.check', {
          stream: 'accounts',
          headers: ['account_number', 'name', 'type', 'pulse_cost_category'],
          rows: [['5990', 'X', 'expense', 'freight']],
        })
      ).error?.message,
    ).toMatch(/Pulse cost category/);
  }, 60_000);

  it('a header that is not known is never dropped without a word', async () => {
    const file = {
      stream: 'customers',
      headers: ['customer_code', 'name', 'Shoe size'],
      rows: [['SHOE', 'Shoe Co', '9']],
    };
    expect((await call('write', 'imports.check', file)).error?.message).toMatch(/does not know "Shoe size"/);
    const batch = await save('imports.check', { ...file, leaveOut: ['Shoe size'] });
    await save('imports.discard', { batchId: batch.id });
    // A header left out goes with its cells, even one that names a column.
    const left = await save('imports.check', {
      stream: 'customers',
      headers: ['customer_code', 'name', 'notes'],
      rows: [['LO1', 'Leave Out', 'secret note']],
      leaveOut: ['notes'],
    });
    expect(left.headers.map((use: { header: string }) => use.header)).toEqual(['customer_code', 'name']);
    await save('imports.discard', { batchId: left.id });
  });

  it('refuses what an import would cut, drop or stop on', async () => {
    const check = (rows: string[][], headers = ['customer_code', 'name', 'notes']) =>
      call('write', 'imports.check', { stream: 'customers', headers, rows });
    expect(
      (
        await check([
          ['D1', 'Dup Name', ''],
          ['D2', 'dup name', ''],
        ])
      ).error?.message,
    ).toMatch(/Rows 2 and 3 are both named/);
    expect((await check([['L1', 'Long', 'x'.repeat(2001)]])).status).toBe(422);
    expect((await check([['W1', 'Wide', '', 'extra']])).error?.message).toMatch(/Row 2 .* more cells/);
    expect(
      (
        await check([
          ['E1', 'Fine', ''],
          ['', '', ' '],
        ])
      ).error?.message,
    ).toMatch(/Row 3 .* empty/);
  });

  it('a cell keeps its exact text', async () => {
    const batch = await save('imports.check', {
      stream: 'vendors',
      headers: ['name', 'phone', 'notes'],
      rows: [['Plus Co', '+1 555 0100', 'Say "hi", then\nwait']],
    });
    await save('imports.commit', { batchId: batch.id });
    const [row] = await org.query<{ phone: string; notes: string }>(
      `select phone, notes from core.vendors where org_id = $1 and name = 'Plus Co'`,
      [org.orgId],
    );
    expect(row).toEqual({ phone: '+1 555 0100', notes: 'Say "hi", then\nwait' });
  });

  it('rejects document imports even when their filename has the token prefix', async () => {
    const [batch] = await org.query<{ id: string }>(
      "insert into ledger.import_batches(org_id,created_by,stream,file_name,status) values ($1,$2,'invoices','API token: invoices.csv','checked') returning id",
      [org.orgId, owner.userId],
    );
    for (const action of ['imports.get', 'imports.rows', 'imports.commit', 'imports.discard'])
      expect((await call('write', action, { batchId: batch!.id })).status, action).toBe(404);
    expect(
      await org.query('select status from ledger.import_batches where org_id=$1 and id=$2', [
        org.orgId,
        batch!.id,
      ]),
    ).toEqual([{ status: 'checked' }]);
  });

  it('works only on imports a token opened', async () => {
    const { checkSetupImport } = await import('@/server/domain/setup-import');
    const mine = await checkSetupImport(owner, {
      stream: 'customers',
      fileName: 'customers.csv',
      text: 'customer_code,name\nZED,Zed\n',
    });
    for (const action of ['imports.get', 'imports.rows', 'imports.commit', 'imports.discard'])
      expect((await call('write', action, { batchId: mine.batchId })).status, action).toBe(404);
    expect((await call('write', 'imports.discard', { batchId: ids.batch })).status).toBe(409);
    expect(
      (
        await call('viewer', 'imports.check', {
          stream: 'customers',
          headers: ['customer_code', 'name'],
          rows: [['A', 'B']],
        })
      ).status,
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
        new Request('http://localhost:3700/api/v1/agent/customers.list', {
          method: 'POST',
          headers,
          body: '{}',
        }),
        'customers.list',
      );
      expect(response.status).toBe(401);
    }
  });

  it('commits a write and its log line together, or neither', async () => {
    const before = await snapshot();
    eventLog.broken = true;
    const reply = await call('write', 'vendors.create', {
      name: 'Unlogged',
      kinds: [],
      tracks1099: false,
      w9OnFile: false,
    });
    eventLog.broken = false;
    expect(reply.status).toBe(500);
    expect(await snapshot()).toEqual(before);
  });

  it('undoes the whole batch when one entry is wrong', async () => {
    const before = await snapshot();
    const reply = await call('write', 'customers.update_many', {
      entries: [
        { id: ids.customer, version: 4, patch: { notes: 'x' } },
        { id: ids.theirCustomer, version: 1, patch: { notes: 'x' } },
      ],
    });
    expect(reply).toMatchObject({ status: 404, error: { message: expect.stringMatching(/^Entry 2: /) } });
    expect(await snapshot()).toEqual(before);
  });

  it('T-08 route status manifest for ledger agent tokens', async () => {
    const manifest = [
      ['read', 'customers.list', 200],
      ['crm', 'customers.list', 403],
      ['viewer', 'invoices.list', 403],
    ] as const;
    for (const [key, action, status] of manifest) {
      const reply = await call(key, action, {});
      expect(reply.status, key + ' ' + action).toBe(status);
      if (status !== 200) expect(reply.data).toBeUndefined();
    }
  });

  it('rechecks Core grants and membership on every read and write with the same token', async () => {
    const tenant = await createTestOrg('agent-grants');
    const initialFlags = process.env.KITSTAK_CORE_ROLE_APPS;
    try {
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'ledger');
      const { ensureLedgerSetup } = await import('@/server/domain/setup');
      await ensureLedgerSetup(tenant.orgId);
      const keeper = await tenant.member('member');
      const params = [tenant.orgId, keeper.userId];
      await tenant.query(
        "insert into ledger.member_roles (org_id,user_id,role) values ($1,$2,'bookkeeper')",
        params,
      );
      const grant = () =>
        tenant.query(
          "insert into core.member_roles (org_id,user_id,app,template) values ($1,$2,'ledger','ledger.bookkeeper')",
          params,
        );
      await grant();
      await tenant.query(
        "insert into core.role_cutover(org_id,app) values ($1,'ledger') on conflict do nothing",
        [tenant.orgId],
      );
      await makeToken('keeper', keeper, ['ledger:write']);

      const check = async (name: string, status: 200 | 401 | 403, key = 'keeper') => {
        const read = await call(key, 'invoices.list');
        const write = await call(key, 'vendors.create', {
          name,
          kinds: ['supplier'],
          tracks1099: false,
          w9OnFile: false,
        });
        expect(read.status, name + ' read').toBe(status);
        expect(write.status, name + ' write').toBe(status);
        const vendors = await tenant.query('select id from core.vendors where org_id=$1 and name=$2', [
          tenant.orgId,
          name,
        ]);
        if (status === 200) {
          expect(read.data.rows).toEqual([]);
          expect(vendors).toEqual([{ id: write.data.id }]);
        } else {
          for (const reply of [read, write]) {
            expect(reply.data).toBeUndefined();
            expect(reply.error?.code).toBe(status === 401 ? 'UNAUTHENTICATED' : 'FORBIDDEN');
          }
          expect(vendors).toEqual([]);
        }
      };

      await check('Initial grant', 200);
      expect(
        await tenant.query(
          "delete from core.member_roles where org_id=$1 and user_id=$2 and app='ledger' returning template",
          params,
        ),
      ).toEqual([{ template: 'ledger.bookkeeper' }]);
      expect(
        await tenant.query('select role from ledger.member_roles where org_id=$1 and user_id=$2', params),
      ).toEqual([{ role: 'bookkeeper' }]);
      await check('Revoked grant', 403);
      await grant();
      await check('Restored grant', 200);

      const membership = (role: string) =>
        tenant.query('update core.member set role=$3 where organization_id=$1 and user_id=$2', [
          ...params,
          role,
        ]);
      await membership('deactivated:member');
      await check('Deactivated member', 401);
      await membership('member');
      // Unlike a grant change, suspension permanently revokes the token (0012_core_api_tokens).
      expect(
        await tenant.query('select revoked_at is not null as revoked from core.api_tokens where id=$1', [
          tokens.keeper!.id,
        ]),
      ).toEqual([{ revoked: true }]);
      await check('Reactivated member', 401);
      await makeToken('replacement', keeper, ['ledger:write']);
      await check('Replacement token', 200, 'replacement');
    } finally {
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', initialFlags);
      await tenant.destroy();
    }
  }, 60_000);

  it('a revoked token, and an owner who must change their password, stop at once', async () => {
    await makeToken('gone', owner, ['ledger:write']);
    expect((await call('gone', 'customers.list')).status).toBe(200);
    await scope.asSystem('test: revoke a token', () =>
      revokeApiToken(database.db, {
        orgId: owner.orgId,
        tokenId: tokens.gone!.id,
        actorId: owner.userId,
        actorIsManager: false,
      }),
    );
    expect((await call('gone', 'customers.list')).status).toBe(401);

    await org.query(
      `insert into core.account (id, account_id, provider_id, user_id, password, created_at, updated_at) values (gen_random_uuid(), $1::text, 'credential', $1::uuid, 'hash-x', now(), now())`,
      [owner.userId],
    );
    await org.query(
      `insert into core.password_change_required (user_id, credential_hash) values ($1, 'hash-x')`,
      [owner.userId],
    );
    expect((await call('write', 'customers.list')).status).toBe(403);
    await org.query('delete from core.password_change_required where user_id = $1', [owner.userId]);
    expect((await call('write', 'customers.list')).status).toBe(200);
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
            expect(output.inside).toBe('ledger_app');
            expect(await asLoginRole(tx, DB_GUARD_ROLE, name)).not.toBe('ledger_app');
            expect(await name()).toBe('ledger_app');
          },
        },
      ),
    );
    expect(seen.outside).not.toBe('ledger_app');
    expect(currentUnitOfWork()).toBeNull();
  });

  it('a nested transaction is a savepoint of it, and a dry run leaves nothing', async () => {
    const add = (name: string) =>
      db.execute(
        sql`insert into ledger.terms (org_id, name, kind) values (${org.orgId}::uuid, ${name}, 'due_on_receipt')`,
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
            (await db.execute(sql`select count(*)::int as n from ledger.terms`)).rows[0] as { n: number }
          ).n;
        },
        { dryRun: true, beforeCommit: async () => undefined },
      ),
    );
    expect(seen).toBe(2);
    expect(await org.query('select 1 from ledger.terms where org_id = $1', [org.orgId])).toEqual([]);
  });

  it('cannot see or write another workspace', async () => {
    const otherOrg = await createTestOrg('agent-unit-other');
    const attempt = withOrg(org.orgId, () =>
      runUnitOfWork(
        getDb(),
        () =>
          db.execute(
            sql`insert into ledger.terms (org_id, name, kind) values (${otherOrg.orgId}::uuid, 'X', 'due_on_receipt')`,
          ),
        { dryRun: false, beforeCommit: async () => undefined },
      ),
    );
    await expect(attempt).rejects.toThrow();
    expect(dbGuardRefusals(true).join()).toContain('row-level security');
    expect(await otherOrg.query('select 1 from ledger.terms where org_id = $1', [otherOrg.orgId])).toEqual(
      [],
    );
    await otherOrg.destroy();
  }, 60_000);
});
