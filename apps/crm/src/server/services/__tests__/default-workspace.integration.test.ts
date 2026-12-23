/**
 * T-26 (LIFE-01): an organization made in the Portal has no CRM workspace when it first opens
 * the CRM. The default workspace is set up once, by a person who may create one, and two
 * requests at the same moment still leave exactly one workspace.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestOrgs, ctxFor, databaseAvailable, type TestOrg } from './db-fixture';

const available = await databaseAvailable();

// Real database round trips (five template boards per workspace) can pass the 5s default on a busy machine.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

describe.skipIf(!available)('default CRM workspace on first activation', async () => {
  const { and, eq, isNull } = await import('drizzle-orm');
  const schema = await import('@/server/db/schema');
  const { ensureDefaultWorkspace, DEFAULT_WORKSPACE_NAME } = await import('../default-workspace');
  const { getSetupGuide } = await import('../setup-guide');
  const { listWorkspaces } = await import('../workspaces');
  const { permissionsFor } = await import('@/server/rbac/permissions');
  const { ForbiddenError } = await import('@/server/http/errors');

  let fixture: Awaited<ReturnType<typeof createTestOrgs>>;
  let first: TestOrg;
  let racing: TestOrg;
  let denied: TestOrg;
  let other: TestOrg;
  let viewOnly: TestOrg;

  const ctxOf = async (org: TestOrg, userKey: string) => {
    const ctx = await ctxFor(org, userKey);
    return { ...ctx, permissions: permissionsFor(ctx.roles) };
  };
  const liveWorkspaces = async (org: TestOrg) => {
    const { db } = await import('@/server/db');
    return db
      .select({ id: schema.workspaces.id, name: schema.workspaces.name })
      .from(schema.workspaces)
      .where(and(eq(schema.workspaces.orgId, org.orgId), isNull(schema.workspaces.deletedAt)));
  };
  const liveBoards = async (org: TestOrg) => {
    const { db } = await import('@/server/db');
    return db
      .select({ id: schema.boards.id, workspaceId: schema.boards.workspaceId })
      .from(schema.boards)
      .where(and(eq(schema.boards.orgId, org.orgId), isNull(schema.boards.deletedAt)));
  };

  beforeAll(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    // Orgs as the Portal makes them: an organization and its people, nothing in the CRM yet.
    fixture = await createTestOrgs([
      { key: 'first', users: { owner: 'owner', viewer: 'viewer' } },
      { key: 'racing', users: { owner: 'owner', admin: 'admin' } },
      { key: 'denied', users: { owner: 'owner', viewer: 'viewer' } },
      { key: 'other', users: { owner: 'owner' } },
      { key: 'viewonly', users: { owner: 'owner' } },
      { key: 'boardrule', users: { owner: 'owner', member: 'member' } },
    ]);
    first = fixture.orgs.first!;
    racing = fixture.orgs.racing!;
    denied = fixture.orgs.denied!;
    other = fixture.orgs.other!;
    viewOnly = fixture.orgs.viewonly!;
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await fixture?.cleanup();
  });

  it('an existing org with no workspace is told so, then gets the default workspace once', async () => {
    const owner = await ctxOf(first, 'owner');
    expect(await listWorkspaces(owner)).toEqual([]);
    const before = await getSetupGuide(owner);
    expect(before.workspaceSetup).toBe('can_set_up');

    const result = await ensureDefaultWorkspace(owner);
    expect(result.created).toBe(true);

    const workspaces = await liveWorkspaces(first);
    expect(workspaces).toEqual([{ id: result.workspaceId, name: DEFAULT_WORKSPACE_NAME }]);
    const boards = await liveBoards(first);
    expect(boards.length).toBeGreaterThan(0);
    expect(boards.every((board) => board.workspaceId === result.workspaceId)).toBe(true);

    const after = await getSetupGuide(owner);
    expect(after.workspaceSetup).toBe('exists');
    expect(after.steps.find((step) => step.key === 'crm_workspace')?.status).toBe('done');
    // The onboarding step stays: the first deal is still the person's to add.
    expect(after.steps.find((step) => step.key === 'crm_first_deal')?.status).toBe('ready');

    // A second press changes nothing.
    const again = await ensureDefaultWorkspace(owner);
    expect(again).toEqual({ workspaceId: result.workspaceId, created: false });
    expect(await liveWorkspaces(first)).toHaveLength(1);
    expect(await liveBoards(first)).toHaveLength(boards.length);
  });

  it('two requests at the same moment leave one workspace', async () => {
    const owner = await ctxOf(racing, 'owner');
    const admin = await ctxOf(racing, 'admin');
    const results = await Promise.all([
      ensureDefaultWorkspace(owner),
      ensureDefaultWorkspace(admin),
      ensureDefaultWorkspace(owner),
    ]);
    const workspaces = await liveWorkspaces(racing);
    expect(workspaces).toHaveLength(1);
    expect(results.filter((result) => result.created)).toHaveLength(1);
    expect(new Set(results.map((result) => result.workspaceId))).toEqual(new Set([workspaces[0]!.id]));
  });

  it('a person who may not create a workspace is refused and told to ask an admin', async () => {
    const viewer = await ctxOf(denied, 'viewer');
    expect((await getSetupGuide(viewer)).workspaceSetup).toBe('ask_admin');
    await expect(ensureDefaultWorkspace(viewer)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await liveWorkspaces(denied)).toEqual([]);
  });

  it('honours the board rule of the org: the default workspace comes with boards', async () => {
    const org = fixture.orgs.boardrule!;
    const { updateOrgPolicy } = await import('../admin-org');
    const owner = await ctxOf(org, 'owner');
    const member = await ctxOf(org, 'member');
    expect((await getSetupGuide(member)).workspaceSetup).toBe('can_set_up');
    await updateOrgPolicy(owner, { boardCreation: 'admins' }, null);
    expect((await getSetupGuide(member)).workspaceSetup).toBe('ask_admin');
    await expect(ensureDefaultWorkspace(member)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await liveWorkspaces(org)).toEqual([]);
    // An admin is not held by the rule.
    expect((await ensureDefaultWorkspace(owner)).created).toBe(true);
  });

  it('view only: the route makes nothing, and reading the guide makes nothing either', async () => {
    const session = await import('@/server/auth/session');
    const { entitlements } = await import('@kitstak/db/schema');
    const { clearEntitlementsCache, setEntitlement } = await import('@kitstak/entitlements');
    type EntitlementsDb = import('@kitstak/entitlements').EntitlementsDb;
    const { db } = await import('@/server/db');
    const { POST } = await import('@/app/api/v1/setup-guide/workspace/route');
    const { GET } = await import('@/app/api/v1/setup-guide/route');
    const owner = await ctxOf(viewOnly, 'owner');
    const request = (method: string) =>
      new Request('http://localhost:3100/api/v1/setup-guide/workspace', {
        method,
        headers: { 'x-org-id': viewOnly.orgId, origin: 'http://localhost:3100' },
      });
    const context = { params: Promise.resolve({}) };
    try {
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
      // A free trial that ended yesterday: the CRM is view only.
      await setEntitlement(db as unknown as EntitlementsDb, {
        orgId: viewOnly.orgId,
        module: 'crm',
        status: 'trialing',
        source: 'trial',
        periodEnd: new Date(Date.now() - 24 * 60 * 60 * 1000),
        seats: null,
        stripeSubscriptionId: null,
        stripePriceId: null,
      });
      clearEntitlementsCache();
      vi.spyOn(session, 'getSessionFromHeaders').mockResolvedValue({
        user: { id: owner.userId },
        session: { id: crypto.randomUUID() },
      } as Awaited<ReturnType<typeof session.getSessionFromHeaders>>);

      const write = await POST(request('POST'), context);
      expect(write.status).toBe(402);
      expect((await write.json()).error.code).toBe('plan.read_only');

      const read = await GET(request('GET'), context);
      expect(read.status).toBe(200);
      expect((await read.json()).data.workspaceSetup).toBe('can_set_up');
      expect(await liveWorkspaces(viewOnly)).toEqual([]);
    } finally {
      vi.restoreAllMocks();
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
      await db.delete(entitlements).where(eq(entitlements.orgId, viewOnly.orgId));
      clearEntitlementsCache();
    }
  });

  it('stays inside the org of the caller', async () => {
    await ensureDefaultWorkspace(await ctxOf(racing, 'owner'));
    expect(await liveWorkspaces(other)).toEqual([]);
    expect((await getSetupGuide(await ctxOf(other, 'owner'))).workspaceSetup).toBe('can_set_up');
  });
});
