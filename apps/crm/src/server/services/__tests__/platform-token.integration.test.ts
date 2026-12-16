/**
 * Platform API tokens through the real route handlers and the dev Postgres (isolated throwaway
 * orgs): scope and role both apply, other orgs stay out of reach, a dry run leaves nothing behind,
 * and every write is logged. Skipped when the database is not reachable.
 */
import { createApiToken, revokeApiToken } from '@kitstak/db/api-tokens';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestOrgs, ctxFor, databaseAvailable, type TestOrg } from './db-fixture';

const available = await databaseAvailable();
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const passwordChange = vi.hoisted(() => ({ mustChangePassword: vi.fn() }));
vi.mock('@/server/auth/password-change', () => passwordChange);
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

interface Reply {
  readonly status: number;
  readonly ok: boolean;
  readonly data: any; // eslint-disable-line @typescript-eslint/no-explicit-any -- JSON of many routes
  readonly meta?: { readonly dryRun?: boolean };
  readonly error?: { readonly code: string; readonly message: string };
}

describe.skipIf(!available)('platform API tokens (integration)', async () => {
  const { db } = await import('@/server/db');
  const { createWorkspace } = await import('../workspaces');
  const { createBoard } = await import('../boards');
  const { getLimiter } = await import('@/server/rate-limit');
  const itemsRoute = await import('@/app/api/v1/boards/[boardId]/items/route');
  const bulkRoute = await import('@/app/api/v1/boards/[boardId]/items/bulk/route');
  const itemRoute = await import('@/app/api/v1/items/[itemId]/route');
  const updatesRoute = await import('@/app/api/v1/items/[itemId]/updates/route');
  const moveRoute = await import('@/app/api/v1/items/[itemId]/move/route');
  const lifecycleRoute = await import('@/app/api/v1/items/[itemId]/lifecycle/route');
  const subitemsRoute = await import('@/app/api/v1/items/[itemId]/subitems/route');
  const groupsRoute = await import('@/app/api/v1/boards/[boardId]/groups/route');
  const columnsRoute = await import('@/app/api/v1/boards/[boardId]/columns/route');
  const labelsRoute = await import('@/app/api/v1/cells/boards/[boardId]/columns/[columnId]/labels/route');
  const boardsRoute = await import('@/app/api/v1/boards/route');
  const infoRoute = await import('@/app/api/v1/platform-token/route');
  const favoritesRoute = await import('@/app/api/v1/favorites/route');

  let fixture: Awaited<ReturnType<typeof createTestOrgs>>;
  let org: TestOrg;
  let other: TestOrg;
  let boardId: string;
  let workspaceId: string;
  let otherBoardId: string;
  const tokens: Record<string, { token: string; id: string }> = {};

  async function makeToken(key: string, owner: TestOrg, userKey: string, scopes: string[]): Promise<void> {
    const made = await createApiToken(db, {
      orgId: owner.orgId,
      userId: owner.users[userKey]!.id,
      name: key,
      scopes,
      days: 7,
    });
    tokens[key] = { token: made.token, id: made.record.id };
  }

  type Handler = (
    request: Request,
    context: { params: Promise<Record<string, string>> },
  ) => Promise<Response>;

  async function call(
    handler: unknown,
    key: string,
    method: string,
    input: { params?: Record<string, string>; body?: unknown; dry?: boolean; orgId?: string } = {},
  ): Promise<Reply> {
    const request = new Request('http://localhost:3100/api/v1/test', {
      method,
      headers: {
        authorization: `Bearer ${tokens[key]?.token ?? key}`,
        'x-forwarded-for': '203.0.113.7',
        ...(input.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(input.dry ? { 'x-kitstak-dry-run': '1' } : {}),
        ...(input.orgId ? { 'x-org-id': input.orgId } : {}),
      },
      body: input.body === undefined ? undefined : JSON.stringify(input.body),
    });
    const response = await (handler as Handler)(request, { params: Promise.resolve(input.params ?? {}) });
    return { status: response.status, ...((await response.json()) as Omit<Reply, 'status'>) };
  }

  async function events(key: string): Promise<Record<string, unknown>[]> {
    const result = await db.execute(
      sql`select action, ok, dry_run, error_code, target from core.api_token_events where token_id = ${tokens[key]!.id}::uuid order by at, id`,
    );
    return result.rows as Record<string, unknown>[];
  }

  const TABLES = [
    'items',
    'updates',
    'activity_log',
    'notifications',
    'boards',
    'columns',
    'groups',
    'audit_log',
    'item_links',
  ] as const;

  async function count(table: (typeof TABLES)[number]): Promise<number> {
    const result = await db.execute(
      sql`select count(*)::int as n from ${sql.raw(`crm.${table}`)} where org_id = ${org.orgId}::uuid`,
    );
    return (result.rows[0] as { n: number }).n;
  }

  /** Row counts, and a fingerprint of every record, column and board, so a changed value shows too. */
  async function snapshot(): Promise<unknown> {
    const counts = await Promise.all(TABLES.map(async (table) => [table, await count(table)]));
    const prints = await db.execute(sql`
      select (select md5(string_agg(i::text, '|' order by i.id)) from crm.items i where org_id = ${org.orgId}::uuid) as items,
             (select md5(string_agg(c::text, '|' order by c.id)) from crm.columns c where org_id = ${org.orgId}::uuid) as columns,
             (select md5(string_agg(b::text, '|' order by b.id)) from crm.boards b where org_id = ${org.orgId}::uuid) as boards`);
    return { counts, prints: prints.rows[0] };
  }

  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    passwordChange.mustChangePassword.mockResolvedValue(false);
    fixture = await createTestOrgs([
      { key: 'pat', users: { owner: 'owner', viewer: 'viewer', rep: 'member' } },
      { key: 'patother', users: { owner: 'owner' } },
    ]);
    org = fixture.orgs.pat as TestOrg;
    other = fixture.orgs.patother as TestOrg;
    const owner = await ctxFor(org, 'owner');
    workspaceId = (await createWorkspace(owner, { name: 'Sales', color: 'blue', kind: 'open' })).id;
    boardId = (
      await createBoard(owner, { workspaceId, name: 'Leads', privacy: 'main', withSampleData: false })
    ).id;
    const otherOwner = await ctxFor(other, 'owner');
    const otherWorkspace = await createWorkspace(otherOwner, { name: 'Other', color: 'blue', kind: 'open' });
    otherBoardId = (
      await createBoard(otherOwner, {
        workspaceId: otherWorkspace.id,
        name: 'Theirs',
        privacy: 'main',
        withSampleData: false,
      })
    ).id;
    await makeToken('write', org, 'owner', ['crm:write']);
    await makeToken('read', org, 'owner', ['crm:read']);
    await makeToken('viewer', org, 'viewer', ['crm:write']);
    await makeToken('projects', org, 'owner', ['projects:write']);
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await fixture?.cleanup();
  });

  it('says what the token is', async () => {
    const reply = await call(infoRoute.GET, 'write', 'GET');
    expect(reply.status).toBe(200);
    expect(reply.data).toMatchObject({
      app: 'crm',
      name: 'write',
      scopes: ['crm:read', 'crm:write'],
      org: { id: org.orgId },
      role: 'owner',
    });
    expect(reply.data.permissions).toContain('item:write');
    expect(reply.data.permissions).not.toContain('item:delete');
    expect(JSON.stringify(reply)).not.toContain(tokens.write!.token);
  });

  it('creates a record and logs one event with ids only', async () => {
    const reply = await call(itemsRoute.POST, 'write', 'POST', {
      params: { boardId },
      body: { name: 'Acme Foods' },
    });
    expect(reply.status).toBe(201);
    const last = (await events('write')).at(-1);
    expect(last).toMatchObject({
      ok: true,
      dry_run: false,
      error_code: null,
      target: { boardId, count: 1, ids: [reply.data.id] },
    });
    expect(JSON.stringify(last)).not.toContain('Acme');
  });

  it('a dry run of every write route answers like the write and leaves nothing behind', async () => {
    const column = await call(columnsRoute.POST, 'write', 'POST', {
      params: { boardId },
      body: { title: 'Dry source', type: 'dropdown' },
    });
    const group = await call(groupsRoute.POST, 'write', 'POST', {
      params: { boardId },
      body: { title: 'Dry target' },
    });
    const item = await call(itemsRoute.POST, 'write', 'POST', {
      params: { boardId },
      body: { name: 'Dry base' },
    });
    const board = { boardId };
    const record = { itemId: item.data.id as string };
    const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Dry' }] }] };
    const before = await snapshot();
    const eventsBefore = (await events('write')).length;

    const routes: [string, unknown, string, { params?: Record<string, string>; body: unknown }][] = [
      ['item', itemsRoute.POST, 'POST', { params: board, body: { name: 'Dry' } }],
      ['bulk', bulkRoute.POST, 'POST', { params: board, body: { items: [{ name: 'A' }, { name: 'B' }] } }],
      ['board', boardsRoute.POST, 'POST', { body: { workspaceId, name: 'Dry board' } }],
      ['column', columnsRoute.POST, 'POST', { params: board, body: { title: 'Dry column', type: 'status' } }],
      [
        'labels',
        labelsRoute.POST,
        'POST',
        { params: { boardId, columnId: column.data.id }, body: { labels: [{ name: 'Dry label' }] } },
      ],
      ['group', groupsRoute.POST, 'POST', { params: board, body: { title: 'Dry group' } }],
      ['patch', itemRoute.PATCH, 'PATCH', { params: record, body: { name: 'Dry renamed' } }],
      ['move', moveRoute.POST, 'POST', { params: record, body: { groupId: group.data.id } }],
      ['archive', lifecycleRoute.POST, 'POST', { params: record, body: { action: 'archive' } }],
      ['subitem', subitemsRoute.POST, 'POST', { params: record, body: { name: 'Dry sub' } }],
      ['update', updatesRoute.POST, 'POST', { params: record, body: { body: doc } }],
    ];
    for (const [label, handler, method, input] of routes) {
      const reply = await call(handler, 'write', method, { ...input, dry: true });
      expect(reply, label).toMatchObject({ status: 200, ok: true, meta: { dryRun: true } });
      expect(await snapshot(), label).toEqual(before);
    }
    const logged = (await events('write')).slice(eventsBefore);
    expect(logged).toHaveLength(routes.length);
    for (const event of logged) expect(event).toMatchObject({ ok: true, dry_run: true, target: { ids: [] } });

    // The same calls for real do change something, so the checks above can fail.
    for (const [label, handler, method, input] of routes) {
      expect((await call(handler, 'write', method, input)).ok, label).toBe(true);
    }
    expect(await snapshot()).not.toEqual(before);
  });

  it('commits a write and its log line together, or neither', async () => {
    const before = await snapshot();
    eventLog.broken = true;
    const reply = await call(itemsRoute.POST, 'write', 'POST', {
      params: { boardId },
      body: { name: 'Unlogged' },
    });
    eventLog.broken = false;
    expect(reply.status).toBe(500);
    expect(await snapshot()).toEqual(before);
  });

  it('charges refused requests against the token too', async () => {
    const consume = vi.spyOn(getLimiter(), 'consume');
    const reply = await call(itemsRoute.POST, 'write', 'POST', { params: { boardId }, body: { name: '' } });
    expect(reply.status).toBe(422);
    const keys = consume.mock.calls.map(([key]) => key);
    consume.mockRestore();
    expect(keys.filter((key) => key === `apiTokenWrite:${tokens.write!.id}`)).toHaveLength(1);
    expect(keys.some((key) => key.startsWith('mutation:'))).toBe(false);
  });

  it('makes a board with no rows when asked', async () => {
    const rows = async (id: string) =>
      (await call(itemsRoute.GET, 'write', 'GET', { params: { boardId: id } })).data.length as number;
    const empty = await call(boardsRoute.POST, 'write', 'POST', {
      body: { workspaceId, name: 'Empty', empty: true },
    });
    expect(await rows(empty.data.id)).toBe(0);
    const usual = await call(boardsRoute.POST, 'write', 'POST', { body: { workspaceId, name: 'Usual' } });
    expect(await rows(usual.data.id)).toBe(3);
  });

  it('a dry run still reports what the real write would refuse', async () => {
    const reply = await call(itemsRoute.POST, 'write', 'POST', {
      params: { boardId },
      body: { name: 'X', values: { nope: 1 } },
      dry: true,
    });
    expect(reply.ok).toBe(false);
    expect(reply.status).toBeGreaterThanOrEqual(400);
    expect((await events('write')).at(-1)).toMatchObject({ ok: false, dry_run: true });
  });

  it('refuses a dry run header without a platform token instead of writing', async () => {
    const before = await count('items');
    const reply = await call(itemsRoute.POST, 'Bearer-nothing', 'POST', {
      params: { boardId },
      body: { name: 'X' },
      dry: true,
    });
    expect(reply.status).toBe(400);
    expect(await count('items')).toBe(before);
  });

  it('a read token reads and cannot write, and the refusal is logged', async () => {
    expect((await call(itemsRoute.GET, 'read', 'GET', { params: { boardId } })).status).toBe(200);
    const reply = await call(itemsRoute.POST, 'read', 'POST', { params: { boardId }, body: { name: 'X' } });
    expect(reply).toMatchObject({ status: 403, error: { code: 'FORBIDDEN' } });
    expect((await events('read')).at(-1)).toMatchObject({ ok: false, error_code: 'FORBIDDEN' });
  });

  it('a write token never exceeds its owner: a viewer cannot write', async () => {
    const reply = await call(itemsRoute.POST, 'viewer', 'POST', { params: { boardId }, body: { name: 'X' } });
    expect(reply.status).toBe(403);
    expect((await call(itemsRoute.GET, 'viewer', 'GET', { params: { boardId } })).status).toBe(200);
  });

  it('a token for another app opens nothing', async () => {
    expect((await call(itemsRoute.GET, 'projects', 'GET', { params: { boardId } })).status).toBe(403);
    expect((await call(infoRoute.GET, 'projects', 'GET')).status).toBe(403);
  });

  it('stays in its organization, by id and by header', async () => {
    const byId = await call(itemsRoute.POST, 'write', 'POST', {
      params: { boardId: otherBoardId },
      body: { name: 'X' },
    });
    expect(byId.status).toBe(404);
    const byHeader = await call(itemsRoute.POST, 'write', 'POST', {
      params: { boardId: otherBoardId },
      body: { name: 'X' },
      orgId: other.orgId,
    });
    expect(byHeader.status).toBe(404);
  });

  it('refuses deletes and every route that is not flagged', async () => {
    const made = await call(itemsRoute.POST, 'write', 'POST', {
      params: { boardId },
      body: { name: 'Keep me' },
    });
    const del = await call(itemRoute.DELETE, 'write', 'DELETE', { params: { itemId: made.data.id } });
    expect(del.status).toBe(403);
    // A flagged file's unflagged neighbor, and a write that only asks for a read permission.
    expect(
      (await call(labelsRoute.PUT, 'write', 'PUT', { params: { boardId, columnId: boardId }, body: {} }))
        .status,
    ).toBe(403);
    expect((await call(favoritesRoute.POST, 'write', 'POST', { body: { boardId } })).status).toBe(403);
  });

  it('moves between groups but not to another board', async () => {
    const made = await call(itemsRoute.POST, 'write', 'POST', {
      params: { boardId },
      body: { name: 'Mover' },
    });
    const reply = await call(moveRoute.POST, 'write', 'POST', {
      params: { itemId: made.data.id },
      body: { boardId: otherBoardId },
    });
    expect(reply).toMatchObject({ status: 403 });
    expect(reply.error?.message).toContain('not to another board');
  });

  it('updates a record and adds a comment as the token owner', async () => {
    const made = await call(itemsRoute.POST, 'write', 'POST', {
      params: { boardId },
      body: { name: 'Old name' },
    });
    const patched = await call(itemRoute.PATCH, 'write', 'PATCH', {
      params: { itemId: made.data.id },
      body: { name: 'New name' },
    });
    expect(patched).toMatchObject({ status: 200, data: { name: 'New name' } });
    const body = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'From monday' }] }],
    };
    const update = await call(updatesRoute.POST, 'write', 'POST', {
      params: { itemId: made.data.id },
      body: { body },
    });
    expect(update.status).toBe(201);
    const author = await db.execute(
      sql`select author_id::text as id from crm.updates where id = ${update.data.id}::uuid`,
    );
    expect((author.rows[0] as { id: string }).id).toBe(org.users.owner!.id);
  });

  it('adds missing labels and leaves the others alone, even when two calls race', async () => {
    const column = await call(columnsRoute.POST, 'write', 'POST', {
      params: { boardId },
      body: { title: 'Source', type: 'dropdown' },
    });
    const params = { boardId, columnId: column.data.id as string };
    const replies = await Promise.all([
      call(labelsRoute.POST, 'write', 'POST', { params, body: { labels: [{ name: 'Trade show' }] } }),
      call(labelsRoute.POST, 'write', 'POST', {
        params,
        body: { labels: [{ name: 'Referral' }, { name: 'trade SHOW' }] },
      }),
    ]);
    expect(replies.map((reply) => reply.status)).toEqual([200, 200]);
    const list = await call(columnsRoute.GET, 'write', 'GET', { params: { boardId } });
    const saved = list.data.find((entry: { id: string }) => entry.id === params.columnId);
    const names = saved.settings.labels.map((label: { name: string }) => label.name.toLowerCase()).sort();
    expect(names).toEqual(['referral', 'trade show']);
    expect(new Set(saved.settings.labels.map((label: { id: string }) => label.id)).size).toBe(2);
  });

  it('waits for a label change in flight instead of overwriting it', async () => {
    const column = await call(columnsRoute.POST, 'write', 'POST', {
      params: { boardId },
      body: { title: 'Slow', type: 'dropdown' },
    });
    const columnId = column.data.id as string;
    const slow = { labels: [{ id: 'slow1', name: 'Slow one', color: 'blue', position: 0 }] };
    let reply: Promise<Reply> | undefined;
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`update crm.columns set settings = ${JSON.stringify(slow)}::jsonb where id = ${columnId}::uuid`,
      );
      reply = call(labelsRoute.POST, 'write', 'POST', {
        params: { boardId, columnId },
        body: { labels: [{ name: 'Fast one' }] },
      });
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    const saved = await reply!;
    expect(saved.data.settings.labels.map((label: { name: string }) => label.name)).toEqual([
      'Slow one',
      'Fast one',
    ]);
  });

  it('stops the moment the owner must change their password', async () => {
    passwordChange.mustChangePassword.mockResolvedValue(true);
    const reply = await call(itemsRoute.POST, 'write', 'POST', { params: { boardId }, body: { name: 'X' } });
    passwordChange.mustChangePassword.mockResolvedValue(false);
    expect(reply.status).toBe(403);
  });

  it('limits records per token and tells when to try again', async () => {
    await makeToken('flood', org, 'owner', ['crm:write']);
    const items = Array.from({ length: 400 }, (_, index) => ({ name: `Row ${index}` }));
    expect(
      (await call(bulkRoute.POST, 'flood', 'POST', { params: { boardId }, body: { items }, dry: true }))
        .status,
    ).toBe(200);
    const second = await call(bulkRoute.POST, 'flood', 'POST', {
      params: { boardId },
      body: { items },
      dry: true,
    });
    expect(second).toMatchObject({ status: 429, error: { code: 'RATE_LIMITED' } });
    expect(await events('flood')).toHaveLength(1);
  });

  it('splits the ids of a large bulk write over several events', async () => {
    await makeToken('bulk', org, 'owner', ['crm:write']);
    const items = Array.from({ length: 100 }, (_, index) => ({ name: `Bulk ${index}` }));
    const reply = await call(bulkRoute.POST, 'bulk', 'POST', { params: { boardId }, body: { items } });
    expect(reply.status).toBe(201);
    const logged = (await events('bulk'))
      .map((event) => event.target as { ids: string[]; part: number; parts: number })
      .sort((a, b) => a.part - b.part); // one transaction, so one timestamp
    expect(logged.map((target) => target.ids.length)).toEqual([75, 25]);
    expect(new Set(logged.flatMap((target) => target.ids))).toEqual(
      new Set(reply.data.map((row: { id: string }) => row.id)),
    );
  });

  it('T-08 route status manifest for CRM board items', async () => {
    const params = { boardId };
    for (const [key, status] of [
      ['read', 200],
      ['viewer', 200],
      ['projects', 403],
    ] as const) {
      const reply = await call(itemsRoute.GET, key, 'GET', { params });
      expect(reply.status, key).toBe(status);
    }
    expect((await call(itemsRoute.POST, 'viewer', 'POST', { params, body: { name: 'Denied' } })).status).toBe(
      403,
    );
  });

  it('a revoked token fails at once', async () => {
    await makeToken('revoked', org, 'owner', ['crm:write']);
    expect((await call(infoRoute.GET, 'revoked', 'GET')).status).toBe(200);
    await revokeApiToken(db, {
      orgId: org.orgId,
      tokenId: tokens.revoked!.id,
      actorId: org.users.owner!.id,
      actorIsManager: false,
    });
    expect((await call(infoRoute.GET, 'revoked', 'GET')).status).toBe(401);
    expect((await call(infoRoute.GET, 'ks_pat_short', 'GET')).status).toBe(401);
  });

  it('DYN-26 rechecks CRM assignments and active membership on every use of the same platform token', async () => {
    const isolated = await createTestOrgs([{ key: 'dynamic', users: { owner: 'owner', backup: 'owner' } }]);
    const previousRoles = process.env.KITSTAK_CORE_ROLE_APPS;
    try {
      const tenant = isolated.orgs.dynamic!;
      const owner = await ctxFor(tenant, 'owner');
      const { orgId, userId } = owner;
      const backup = tenant.users.backup!.id;
      const workspace = await createWorkspace(owner, { name: 'Sales', color: 'blue', kind: 'open' });
      const board = await createBoard(owner, {
        workspaceId: workspace.id,
        name: 'Leads',
        privacy: 'main',
        withSampleData: false,
      });
      await makeToken('dynamic', tenant, 'owner', ['crm:write']);
      await db.execute(sql`insert into core.entitlements(org_id,module,status,source,seats)
        values(${orgId},'crm','active','manual',10)`);
      await db.execute(
        sql`insert into core.role_cutover(org_id,app) values (${orgId},'core'),(${orgId},'crm')`,
      );
      // The backup keeps both owner safeguards in force during revocation and suspension.
      await db.execute(sql`insert into core.member_roles(org_id,user_id,app,template) values
        (${orgId},${backup},'core','core.owner'),(${orgId},${backup},'crm','crm.owner'),
        (${orgId},${userId},'core','core.owner')`);
      const grant = () =>
        db.execute(sql`insert into core.member_roles(org_id,user_id,app,template)
        values (${orgId},${userId},'crm','crm.owner')`);
      await grant();
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'core,crm');
      const params = { boardId: board.id };
      const info = (key: string) => call(infoRoute.GET, key, 'GET');
      const read = (key: string) => call(itemsRoute.GET, key, 'GET', { params });
      const write = (key: string, name: string) =>
        call(itemsRoute.POST, key, 'POST', { params, body: { name } });
      const allowed = async (name: string, key = 'dynamic') => {
        expect(await info(key)).toMatchObject({
          status: 200,
          data: { role: 'owner', user: { id: userId }, permissions: expect.arrayContaining(['item:write']) },
        });
        const made = await write(key, name);
        expect(made.status).toBe(201);
        const list = await read(key);
        expect(list.status).toBe(200);
        expect(list.data).toContainEqual(expect.objectContaining({ id: made.data.id, name }));
      };
      const denied = async (status: number, code: string) => {
        for (const response of [
          await read('dynamic'),
          await write('dynamic', 'Forbidden item'),
          await info('dynamic'),
        ]) {
          expect(response).toMatchObject({ status, error: { code } });
          expect(response.data).toBeUndefined();
        }
        expect(
          (
            await db.execute(
              sql`select id from crm.items where board_id=${board.id} and name='Forbidden item'`,
            )
          ).rows,
        ).toEqual([]);
      };

      await allowed('Before revocation');
      await db.execute(
        sql`delete from core.member_roles where org_id=${orgId} and user_id=${userId} and app='crm'`,
      );
      expect(
        (
          await db.execute(
            sql`select role from core.member where organization_id=${orgId} and user_id=${userId}`,
          )
        ).rows,
      ).toEqual([{ role: 'owner' }]);
      await denied(404, 'NOT_FOUND');
      await grant();
      await allowed('After grant restoration');
      await db.execute(
        sql`update core.member set role='deactivated:owner' where organization_id=${orgId} and user_id=${userId}`,
      );
      await denied(401, 'UNAUTHENTICATED');
      await db.execute(
        sql`update core.member set role='owner' where organization_id=${orgId} and user_id=${userId}`,
      );
      // Migration 0012 makes deactivation permanent for previously issued tokens.
      await denied(401, 'UNAUTHENTICATED');
      await makeToken('replacement', tenant, 'owner', ['crm:write']);
      await allowed('After reactivation', 'replacement');
    } finally {
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', previousRoles);
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
      await isolated.cleanup();
    }
  });
});
