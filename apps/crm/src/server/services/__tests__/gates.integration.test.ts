/**
 * Server side gates of the CRM, proved through the real route handlers and the real `withApi`
 * pipeline (session, organization, plan gate, permission) against the dev Postgres:
 *
 *  - DYN-18 Data tables: the item list of a board follows the person's permission and row scope
 *    (board privacy, guest access, organization).
 *  - DYN-21 Operational workflows: converting a lead is refused without its permission, on a view
 *    only plan and from a state that does not allow it, and a refused step changes nothing.
 *  - DYN-23 Reports: dashboard data and exports follow the person's permission and visibility,
 *    keep working while the plan is view only and are locked when the CRM is not in the plan.
 *
 * Only the session lookup is replaced. Membership, roles, board privacy and the plan gate are the
 * real ones. Skipped when the database is not available, except in CI where it must run.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@/server/auth/session';
import { createTestOrgs, ctxFor, databaseAvailable, type TestOrg } from './db-fixture';

const available = process.env.CI === 'true' || process.env.REQUIRE_DB === '1' || (await databaseAvailable());
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

interface ErrorBody {
  readonly ok: false;
  readonly error: { readonly code: string; readonly message: string };
}
interface ItemBody {
  readonly ok: true;
  readonly data: { readonly id: string; readonly name: string }[];
}
interface InsightBody {
  readonly ok: true;
  readonly data: { readonly itemCount: number; readonly total: number; readonly boards: { id: string }[] };
}

describe.skipIf(!available)('CRM server gates: lists, workflow steps and reports (integration)', async () => {
  const { and, count, eq, inArray, isNull } = await import('drizzle-orm');
  const { entitlements } = await import('@kitstak/db/schema');
  const { clearEntitlementsCache, revokeModule, setEntitlement } = await import('@kitstak/entitlements');
  type EntitlementsDbType = import('@kitstak/entitlements').EntitlementsDb;
  const { db } = await import('@/server/db');
  const schema = await import('@/server/db/schema');
  const session = await import('@/server/auth/session');
  const { orgCrmAccess } = await import('@/server/entitlements');
  const { createWorkspace } = await import('../workspaces');
  const { createBoard, getBoardPayload } = await import('../boards');
  const { createItem } = await import('../items');
  const { createDashboard } = await import('../dashboards');
  const { LEAD_CONVERTED_ACTION } = await import('../crm-convert');
  const { GET: listItems } = await import('@/app/api/v1/boards/[boardId]/items/route');
  const { PATCH: patchItem } = await import('@/app/api/v1/items/[itemId]/route');
  const { POST: convert } = await import('@/app/api/v1/crm/leads/[itemId]/convert/route');
  const { POST: queryDashboard } = await import('@/app/api/v1/dashboard-data/[dashboardId]/query/route');
  const { POST: exportRoute } = await import('@/app/api/v1/exports/route');

  const edb = db as unknown as EntitlementsDbType;
  const ORIGIN = 'http://localhost:3100';
  const PRIVATE_ITEMS = ['GATE-ROW-ONE', 'GATE-ROW-TWO', 'GATE-ROW-THREE'];

  let fixture: Awaited<ReturnType<typeof createTestOrgs>>;
  let orgA: TestOrg;
  let orgB: TestOrg;
  let privateBoardId = '';
  let privateItemId = '';
  let leadsBoardId = '';
  let accountsBoardId = '';
  let contactsBoardId = '';
  let leadId = '';
  let secondLeadId = '';
  let accountItemId = '';
  let privateDashboardId = '';
  let sharedDashboardId = '';

  function signIn(org: TestOrg, userKey: string): void {
    vi.spyOn(session, 'getSessionFromHeaders').mockResolvedValue({
      user: { id: org.users[userKey]!.id },
      session: { id: crypto.randomUUID(), createdAt: new Date() },
    } as Session);
  }

  function request(orgId: string, method: string, path: string, body?: unknown): Request {
    return new Request(`${ORIGIN}${path}`, {
      method,
      headers: { 'x-org-id': orgId, origin: ORIGIN, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  const params = (value: Record<string, string>) => ({ params: Promise.resolve(value) });

  const list = (orgId: string, boardId: string) =>
    listItems(request(orgId, 'GET', `/api/v1/boards/${boardId}/items`), params({ boardId }));
  const rename = (orgId: string, itemId: string, name: string) =>
    patchItem(request(orgId, 'PATCH', `/api/v1/items/${itemId}`, { name }), params({ itemId }));
  const convertLead = (orgId: string, itemId: string, tag: string) =>
    convert(
      request(orgId, 'POST', `/api/v1/crm/leads/${itemId}/convert`, {
        account: { mode: 'new', name: `GATE-ACCOUNT-${tag}` },
        contact: { mode: 'new', name: `GATE-CONTACT-${tag}` },
      }),
      params({ itemId }),
    );
  const query = (orgId: string, dashboardId: string) =>
    queryDashboard(
      request(orgId, 'POST', `/api/v1/dashboard-data/${dashboardId}/query`, {
        widget: { type: 'number', config: { kind: 'numbers', aggregate: 'count' } },
      }),
      params({ dashboardId }),
    );
  const exportCsv = (orgId: string, boardId: string) =>
    exportRoute(request(orgId, 'POST', '/api/v1/exports', { boardId, format: 'csv' }), params({}));

  async function itemCount(boardId: string): Promise<number> {
    const [row] = await db
      .select({ value: count() })
      .from(schema.items)
      .where(and(eq(schema.items.boardId, boardId), isNull(schema.items.deletedAt)));
    return row?.value ?? 0;
  }
  async function conversionMarkers(itemId: string): Promise<number> {
    const [row] = await db
      .select({ value: count() })
      .from(schema.activityLog)
      .where(
        and(eq(schema.activityLog.itemId, itemId), eq(schema.activityLog.action, LEAD_CONVERTED_ACTION)),
      );
    return row?.value ?? 0;
  }
  async function itemName(itemId: string): Promise<string | undefined> {
    const [row] = await db
      .select({ name: schema.items.name })
      .from(schema.items)
      .where(eq(schema.items.id, itemId));
    return row?.name;
  }

  /** A free trial that ended yesterday: the CRM is view only. */
  async function makeViewOnly(orgId: string): Promise<void> {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    await db.delete(entitlements).where(eq(entitlements.orgId, orgId));
    await setEntitlement(edb, {
      orgId,
      module: 'crm',
      status: 'trialing',
      source: 'trial',
      periodEnd: new Date(Date.now() - 24 * 60 * 60 * 1000),
      seats: null,
      stripeSubscriptionId: null,
      stripePriceId: null,
    });
    clearEntitlementsCache();
    expect(await orgCrmAccess(orgId)).toBe('read_only');
  }
  /** The CRM is not in the plan. */
  async function makeLocked(orgId: string): Promise<void> {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    await revokeModule(edb, orgId, 'crm');
    clearEntitlementsCache();
    expect(await orgCrmAccess(orgId)).toBe('locked');
  }

  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    fixture = await createTestOrgs([
      {
        key: 'gatea',
        // `member` is on the private board, `outsider` (also a member of the organization) is not.
        users: { owner: 'owner', member: 'member', outsider: 'member', viewer: 'viewer', guest: 'guest' },
      },
      { key: 'gateb', users: { owner: 'owner' } },
    ]);
    orgA = fixture.orgs.gatea as TestOrg;
    orgB = fixture.orgs.gateb as TestOrg;
    const owner = await ctxFor(orgA, 'owner');
    const member = await ctxFor(orgA, 'member');

    const workspace = await createWorkspace(owner, { name: 'Gates', color: 'blue', kind: 'open' });
    const board = async (
      ctx: typeof owner,
      name: string,
      templateId: string,
      privacy: 'main' | 'private',
    ) => {
      const made = await createBoard(ctx, {
        workspaceId: workspace.id,
        name,
        templateId,
        privacy,
        withSampleData: false,
      });
      const payload = await getBoardPayload(ctx, made.id, { limit: 10 });
      return { id: made.id, groupId: payload.groups[0]!.id };
    };

    // The CRM boards a lead conversion needs, open to every member of the organization.
    const leads = await board(owner, 'Gate Leads', 'crm-leads', 'main');
    const accounts = await board(owner, 'Gate Accounts', 'crm-accounts', 'main');
    const contacts = await board(owner, 'Gate Contacts', 'crm-contacts', 'main');
    leadsBoardId = leads.id;
    accountsBoardId = accounts.id;
    contactsBoardId = contacts.id;
    leadId = (await createItem(owner, leads.id, { name: 'GATE-LEAD-ONE', groupId: leads.groupId })).id;
    secondLeadId = (await createItem(owner, leads.id, { name: 'GATE-LEAD-TWO', groupId: leads.groupId })).id;
    accountItemId = (
      await createItem(owner, accounts.id, { name: 'GATE-EXISTING-ACCOUNT', groupId: accounts.groupId })
    ).id;

    // A private board of `member`. Nobody else of the organization is on it.
    const priv = await board(member, 'Gate Private', 'crm-deals', 'private');
    privateBoardId = priv.id;
    for (const name of PRIVATE_ITEMS) {
      const made = await createItem(member, priv.id, { name, groupId: priv.groupId });
      privateItemId ||= made.id;
    }
    const onBoard = await db
      .select({ userId: schema.boardMembers.userId })
      .from(schema.boardMembers)
      .where(eq(schema.boardMembers.boardId, priv.id));
    expect(onBoard.map((row) => row.userId)).toEqual([orgA.users.member!.id]);

    // A private dashboard of `member`, and one shared with the organization. Both read the private board.
    const mine = await createDashboard(member, { name: 'Gate private dashboard', boardIds: [priv.id] });
    privateDashboardId = mine.id;
    await db
      .update(schema.dashboards)
      .set({ config: { boardIds: [priv.id], privacy: 'private' } })
      .where(eq(schema.dashboards.id, mine.id));
    const shared = await createDashboard(member, { name: 'Gate shared dashboard', boardIds: [priv.id] });
    sharedDashboardId = shared.id;
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    clearEntitlementsCache();
    if (fixture) {
      await db.delete(entitlements).where(inArray(entitlements.orgId, [orgA.orgId, orgB.orgId]));
      await fixture.cleanup();
    }
  });

  beforeEach(async () => {
    // Every test starts with the CRM fully in the plan.
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    await db.delete(entitlements).where(eq(entitlements.orgId, orgA.orgId));
    clearEntitlementsCache();
  });

  // DYN-18 Data tables

  it('DYN-18 a member of a private board gets its rows from the list route', async () => {
    signIn(orgA, 'member');
    const response = await list(orgA.orgId, privateBoardId);
    expect(response.status).toBe(200);
    const body = (await response.json()) as ItemBody;
    expect(body.data.map((item) => item.name).sort()).toEqual([...PRIVATE_ITEMS].sort());
  });

  it.each(['outsider', 'viewer', 'guest'] as const)(
    'DYN-18 not on the private board (%s): 404 and no rows',
    async (userKey) => {
      signIn(orgA, userKey);
      const response = await list(orgA.orgId, privateBoardId);
      expect(response.status).toBe(404);
      const text = await response.text();
      expect((JSON.parse(text) as ErrorBody).error.code).toBe('NOT_FOUND');
      expect(text).not.toContain('GATE-ROW');
    },
  );

  it('DYN-18 a guest sees no board they were not added to, an open board included', async () => {
    // The same open board lists its rows for a plain member of the organization.
    signIn(orgA, 'outsider');
    const open = await list(orgA.orgId, leadsBoardId);
    expect(open.status).toBe(200);
    expect(((await open.json()) as ItemBody).data.map((item) => item.name)).toContain('GATE-LEAD-ONE');

    signIn(orgA, 'guest');
    const response = await list(orgA.orgId, leadsBoardId);
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain('GATE-LEAD');
  });

  it('DYN-18 a person of another organization gets nothing, whichever organization they name', async () => {
    signIn(orgB, 'owner');
    // Naming the other organization: they are not a member of it.
    const foreign = await list(orgA.orgId, privateBoardId);
    expect(foreign.status).toBe(404);
    expect(await foreign.text()).not.toContain('GATE-ROW');
    // Naming their own organization with the other one's board id: the board is not theirs.
    const own = await list(orgB.orgId, privateBoardId);
    expect(own.status).toBe(404);
    expect(await own.text()).not.toContain('GATE-ROW');
  });

  it('DYN-18 the list is refused without a session', async () => {
    vi.spyOn(session, 'getSessionFromHeaders').mockResolvedValue(null);
    const response = await list(orgA.orgId, privateBoardId);
    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain('GATE-ROW');
  });

  // DYN-21 Operational workflows

  it('DYN-21 a viewer cannot convert a lead: 403 and nothing is created', async () => {
    const before = [await itemCount(accountsBoardId), await itemCount(contactsBoardId)];
    signIn(orgA, 'viewer');
    const response = await convertLead(orgA.orgId, leadId, 'VIEWER');
    expect(response.status).toBe(403);
    expect(((await response.json()) as ErrorBody).error.code).toBe('FORBIDDEN');
    expect([await itemCount(accountsBoardId), await itemCount(contactsBoardId)]).toEqual(before);
    expect(await conversionMarkers(leadId)).toBe(0);
  });

  it('DYN-21 view only: converting a lead is refused with plan.read_only and nothing is created', async () => {
    const before = [await itemCount(accountsBoardId), await itemCount(contactsBoardId)];
    await makeViewOnly(orgA.orgId);
    signIn(orgA, 'member');
    const response = await convertLead(orgA.orgId, leadId, 'VIEWONLY');
    expect(response.status).toBe(402);
    const body = (await response.json()) as ErrorBody;
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe('plan.read_only');
    expect([await itemCount(accountsBoardId), await itemCount(contactsBoardId)]).toEqual(before);
    expect(await conversionMarkers(leadId)).toBe(0);
  });

  it('DYN-21 view only: an item write is refused and changes nothing, the list read still works', async () => {
    await makeViewOnly(orgA.orgId);
    signIn(orgA, 'member');
    const write = await rename(orgA.orgId, privateItemId, 'GATE-RENAMED');
    expect(write.status).toBe(402);
    expect(((await write.json()) as ErrorBody).error.code).toBe('plan.read_only');
    expect(await itemName(privateItemId)).toBe('GATE-ROW-ONE');

    const read = await list(orgA.orgId, privateBoardId);
    expect(read.status).toBe(200);
    expect(((await read.json()) as ItemBody).data.map((item) => item.name)).toContain('GATE-ROW-ONE');
  });

  it('DYN-21 a record that is not a lead cannot be converted: 404 and nothing is created', async () => {
    const before = [await itemCount(accountsBoardId), await itemCount(contactsBoardId)];
    signIn(orgA, 'member');
    const response = await convertLead(orgA.orgId, accountItemId, 'NOTLEAD');
    expect(response.status).toBe(404);
    expect(((await response.json()) as ErrorBody).error.code).toBe('NOT_FOUND');
    expect([await itemCount(accountsBoardId), await itemCount(contactsBoardId)]).toEqual(before);
    expect(await conversionMarkers(accountItemId)).toBe(0);
  });

  it('DYN-21 a lead converts once: the second conversion is refused as a conflict and creates nothing', async () => {
    const before = [await itemCount(accountsBoardId), await itemCount(contactsBoardId)];
    signIn(orgA, 'member');
    const first = await convertLead(orgA.orgId, secondLeadId, 'FIRST');
    expect(first.status).toBe(201);
    expect(await conversionMarkers(secondLeadId)).toBe(1);
    const after = [await itemCount(accountsBoardId), await itemCount(contactsBoardId)];
    expect(after).toEqual([before[0]! + 1, before[1]! + 1]);

    const second = await convertLead(orgA.orgId, secondLeadId, 'SECOND');
    expect(second.status).toBe(409);
    const body = (await second.json()) as ErrorBody;
    expect(body.error.code).toBe('CONFLICT');
    expect(body.error.message).toBe('This lead was already converted');
    expect([await itemCount(accountsBoardId), await itemCount(contactsBoardId)]).toEqual(after);
    expect(await conversionMarkers(secondLeadId)).toBe(1);
  });

  // DYN-23 Reports

  it('DYN-23 a private dashboard answers its creator and is 404 for another member', async () => {
    signIn(orgA, 'member');
    const mine = await query(orgA.orgId, privateDashboardId);
    expect(mine.status).toBe(200);
    expect(((await mine.json()) as InsightBody).data.itemCount).toBe(PRIVATE_ITEMS.length);

    for (const userKey of ['outsider', 'viewer'] as const) {
      signIn(orgA, userKey);
      const response = await query(orgA.orgId, privateDashboardId);
      expect(response.status).toBe(404);
      expect(((await response.json()) as ErrorBody).error.code).toBe('NOT_FOUND');
    }
  });

  it('DYN-23 a shared dashboard counts only the boards the reader may see', async () => {
    signIn(orgA, 'member');
    const onBoard = await query(orgA.orgId, sharedDashboardId);
    expect(onBoard.status).toBe(200);
    const full = ((await onBoard.json()) as InsightBody).data;
    expect(full.itemCount).toBe(PRIVATE_ITEMS.length);
    expect(full.total).toBe(PRIVATE_ITEMS.length);
    expect(full.boards.map((board) => board.id)).toEqual([privateBoardId]);

    // The same dashboard and the same query, for a member who is not on the private board.
    signIn(orgA, 'outsider');
    const offBoard = await query(orgA.orgId, sharedDashboardId);
    expect(offBoard.status).toBe(200);
    const empty = ((await offBoard.json()) as InsightBody).data;
    expect(empty.itemCount).toBe(0);
    expect(empty.total).toBe(0);
    expect(empty.boards).toEqual([]);
  });

  it('DYN-23 a guest has no dashboard permission: 403 on dashboard data', async () => {
    signIn(orgA, 'guest');
    const response = await query(orgA.orgId, sharedDashboardId);
    expect(response.status).toBe(403);
    expect(((await response.json()) as ErrorBody).error.code).toBe('FORBIDDEN');
  });

  it('DYN-23 dashboard data of another organization is 404', async () => {
    signIn(orgB, 'owner');
    expect((await query(orgA.orgId, sharedDashboardId)).status).toBe(404);
    expect((await query(orgB.orgId, sharedDashboardId)).status).toBe(404);
  });

  it.each(['viewer', 'guest'] as const)(
    'DYN-23 no export permission (%s): 403 and no file',
    async (userKey) => {
      signIn(orgA, userKey);
      const response = await exportCsv(orgA.orgId, leadsBoardId);
      expect(response.status).toBe(403);
      expect(response.headers.get('content-type')).toContain('application/json');
      const text = await response.text();
      expect((JSON.parse(text) as ErrorBody).error.code).toBe('FORBIDDEN');
      expect(text).not.toContain('GATE-LEAD');
    },
  );

  it('DYN-23 an export holds the rows of a board the person is on, and is 404 for a board they are not on', async () => {
    signIn(orgA, 'member');
    const mine = await exportCsv(orgA.orgId, privateBoardId);
    expect(mine.status).toBe(200);
    expect(mine.headers.get('x-export-rows')).toBe(String(PRIVATE_ITEMS.length));
    const csv = await mine.text();
    for (const name of PRIVATE_ITEMS) expect(csv).toContain(name);

    signIn(orgA, 'outsider');
    const other = await exportCsv(orgA.orgId, privateBoardId);
    expect(other.status).toBe(404);
    expect(await other.text()).not.toContain('GATE-ROW');
  });

  it('DYN-23 view only: dashboard data and exports still work, and do not widen who may read', async () => {
    await makeViewOnly(orgA.orgId);
    signIn(orgA, 'member');
    const data = await query(orgA.orgId, privateDashboardId);
    expect(data.status).toBe(200);
    expect(((await data.json()) as InsightBody).data.itemCount).toBe(PRIVATE_ITEMS.length);
    const file = await exportCsv(orgA.orgId, privateBoardId);
    expect(file.status).toBe(200);
    expect(await file.text()).toContain('GATE-ROW-ONE');

    signIn(orgA, 'outsider');
    expect((await query(orgA.orgId, privateDashboardId)).status).toBe(404);
    expect((await exportCsv(orgA.orgId, privateBoardId)).status).toBe(404);
    signIn(orgA, 'viewer');
    expect((await exportCsv(orgA.orgId, leadsBoardId)).status).toBe(403);
    signIn(orgA, 'guest');
    expect((await query(orgA.orgId, sharedDashboardId)).status).toBe(403);
  });

  it('DYN-23 the CRM is not in the plan: dashboard data, exports and the list are locked with 402', async () => {
    await makeLocked(orgA.orgId);
    signIn(orgA, 'member');
    const responses = [
      await query(orgA.orgId, privateDashboardId),
      await exportCsv(orgA.orgId, privateBoardId),
      await list(orgA.orgId, privateBoardId),
    ];
    for (const response of responses) {
      expect(response.status).toBe(402);
      const text = await response.text();
      expect((JSON.parse(text) as ErrorBody).error.code).toBe('entitlement.missing');
      expect(text).not.toContain('GATE-ROW');
    }
  });
});
