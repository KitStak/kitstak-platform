/**
 * The customer panel against the database (UX-09, T-25): the reads stay inside the organization, CRM rows follow
 * the CRM board visibility rule for the person, warehouse roles come from the warehouse's own identity tables,
 * and a locked plan leaves the app's section out.
 */
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { templateAssignment } from '@kitstak/db/member-roles';
import { clearEntitlementsCache } from '@kitstak/entitlements';
import { createTestOrg, databaseReady, TEST_DATABASE_URL, type TestOrg } from '@/test/db';
import type { DomainContext } from '@/server/domain/_shared';

vi.mock('server-only', () => ({}));

const ready = await databaseReady([
  'pm.projects',
  'core.customers',
  'core.capability_settings',
  'crm.customer_links',
  'crm.board_members',
]);

describe.skipIf(!ready)('customer panel reads', () => {
  let org: TestOrg;
  let other: TestOrg;
  let owner: DomainContext;
  let member: DomainContext;
  let guest: DomainContext;
  let outsider: DomainContext;
  let customer = '';
  let dealBoard = '';
  let reads: typeof import('./customer-reads');
  let viewer: typeof import('./viewer');
  let panel: typeof import('./customer');

  const one = async (target: TestOrg, text: string, values: unknown[]) =>
    (await target.query<{ id: string }>(text + ' returning id', values))[0]!.id;

  beforeAll(async () => {
    reads = await import('./customer-reads');
    viewer = await import('./viewer');
    panel = await import('./customer');
    org = await createTestOrg('customer-panel');
    other = await createTestOrg('customer-panel-other');
    // The session adds the Core role of the membership to every request (`server/session.ts`).
    const signedIn = async (target: TestOrg, role: 'owner' | 'member' | 'guest', name: string) => {
      const ctx = await target.member(role, name);
      const core = templateAssignment('core', 'core.' + role);
      return { ...ctx, coreAssignments: core ? [core] : [] };
    };
    owner = await signedIn(org, 'owner', 'Panel Owner');
    member = await signedIn(org, 'member', 'Panel Member');
    guest = await signedIn(org, 'guest', 'Panel Guest');
    outsider = await signedIn(other, 'owner', 'Other Owner');
    customer = await one(org, 'insert into core.customers (org_id, code, name) values ($1, $2, $3)', [
      org.orgId,
      'PANEL1',
      'Panel Co',
    ]);

    const workspace = await one(
      org,
      "insert into crm.workspaces (org_id, name, kind, position) values ($1, 'Sales', 'open', 'a0')",
      [org.orgId],
    );
    const board = (kind: string, privacy: string) =>
      one(
        org,
        'insert into crm.boards (org_id, workspace_id, name, kind, privacy, position) values ($1, $2, $3, $4, $5, $6)',
        [org.orgId, workspace, kind, kind, privacy, 'a0'],
      );
    const accounts = await board('accounts', 'main');
    dealBoard = await board('deals', 'private');
    const group = (boardId: string) =>
      one(org, "insert into crm.groups (org_id, board_id, title, position) values ($1, $2, 'All', 'a0')", [
        org.orgId,
        boardId,
      ]);
    const item = async (boardId: string, name: string, values: object) =>
      one(
        org,
        "insert into crm.items (org_id, board_id, group_id, name, position, values) values ($1, $2, $3, $4, 'a0', $5::jsonb)",
        [org.orgId, boardId, await group(boardId), name, JSON.stringify(values)],
      );
    const account = await item(accounts, 'Panel Co account', {});
    await org.query(
      'insert into crm.customer_links (core_customer_id, org_id, board_id, item_id) values ($1, $2, $3, $4)',
      [customer, org.orgId, accounts, account],
    );
    await item(dealBoard, 'Spring kitting deal', {
      account: { itemIds: [account] },
      deal_value: { amount: '1200', currency: 'USD' },
    });
  });

  afterAll(async () => {
    await org?.destroy();
    await other?.destroy();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    clearEntitlementsCache(org.orgId);
  });

  it('finds a live customer of the organization only', async () => {
    expect((await reads.readCustomer(owner, customer))?.name).toBe('Panel Co');
    expect(await reads.readCustomer(outsider, customer)).toBeNull();
    expect(await reads.readCustomer(owner, 'not-a-uuid')).toBeNull();
    await org.query('update core.customers set deleted_at = now() where id = $1', [customer]);
    expect(await reads.readCustomer(owner, customer)).toBeNull();
    await org.query('update core.customers set deleted_at = null where id = $1', [customer]);
    await expect(panel.customerPanel(outsider, customer)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('reads CRM roles from the membership, and none for a person outside the organization', async () => {
    const { crmViewer } = await import('../crm-viewer');
    expect(await crmViewer(owner)).toMatchObject({ role: 'owner', readAll: true });
    expect(await crmViewer(member)).toMatchObject({ role: 'member', readAll: false });
    expect(await crmViewer(guest)).toMatchObject({ role: 'guest', readAll: false });
    expect(await viewer.crmAssignments({ orgId: org.orgId, userId: outsider.userId })).toEqual([]);
  });

  it('shows CRM rows by the CRM board visibility rule', async () => {
    const deals = async (ctx: DomainContext) =>
      (await reads.crmSection(ctx, customer))?.rows?.map((row) => row.title);
    expect(await deals(owner)).toEqual(['Spring kitting deal']);
    // The account is on a main board of an open workspace; the deal is on a private board.
    const mine = await reads.crmSection(member, customer);
    expect(mine?.facts[0]).toMatchObject({ label: 'Account', value: 'Panel Co account' });
    expect(mine?.rows).toEqual([]);
    expect(await reads.crmSection(guest, customer)).toBeNull();
    // Another organization never reaches the link.
    expect(await reads.crmSection(outsider, customer)).toBeNull();
  });

  it('shows no private board to a person who is not an admin, whatever a custom role holds', async () => {
    // A custom CRM role with `crm.boards.read_all` for a member. The CRM shows every board to an owner or
    // admin only, so the panel does too.
    const reader = await org.member('member', 'Panel Custom Reader');
    const [role] = await org.query<{ id: string }>(
      "insert into core.roles(org_id,app,label) values ($1,'crm','Board reader') returning id",
      [org.orgId],
    );
    for (const permission of ['crm.boards.read_all', 'crm.boards.read', 'crm.items.read'])
      await org.query('insert into core.role_permissions(role_id,permission) values ($1,$2)', [
        role!.id,
        permission,
      ]);
    await org.query(
      "insert into core.member_roles(org_id,user_id,app,role_id,scopes) values ($1,$2,'crm',$3,$4)",
      [org.orgId, reader.userId, role!.id, {}],
    );
    await org.query("insert into core.role_cutover(org_id,app) values ($1,'core'),($1,'crm')", [org.orgId]);
    for (const apps of ['', 'crm']) {
      vi.stubEnv('KITSTAK_CORE_ROLE_APPS', apps);
      const ctx = { ...reader };
      expect((await reads.crmSection(ctx, customer))?.rows ?? []).toEqual([]);
      const built = await panel.customerPanel(ctx, customer);
      const crm = built.sections.find((section) => section.id === 'crm.customer.relationship');
      expect(JSON.stringify(crm ?? {})).not.toContain('Spring kitting deal');
    }
    await org.query('delete from core.role_cutover where org_id = $1', [org.orgId]);
  });

  it('shows a private board to a person who is on it', async () => {
    await org.query('insert into crm.board_members (org_id, board_id, user_id) values ($1, $2, $3)', [
      org.orgId,
      dealBoard,
      member.userId,
    ]);
    expect((await reads.crmSection({ ...member }, customer))?.rows?.map((row) => row.title)).toEqual([
      'Spring kitting deal',
    ]);
  });

  it('lists the customer projects the person can see, with their role on each', async () => {
    const { createProject } = await import('@/server/domain/projects');
    const open = await createProject(owner, { name: 'Panel launch', key: 'PNL', crmCustomerId: customer });
    const closed = await createProject(owner, {
      name: 'Panel private',
      key: 'PNP',
      crmCustomerId: customer,
      visibility: 'private',
    });
    const mine = await reads.customerProjects(owner, customer);
    expect(mine.map((project) => project.id).sort()).toEqual([open.id, closed.id].sort());
    expect(reads.projectAssignments(mine)).toEqual([
      expect.objectContaining({ role: 'projects.project_owner', scopes: { project: expect.any(Array) } }),
    ]);
    expect((await reads.customerProjects(member, customer)).map((project) => project.id)).toEqual([open.id]);
    expect(await reads.customerProjects(outsider, customer)).toEqual([]);
  });

  it('builds the panel for a full plan and leaves locked apps out', async () => {
    const full = await panel.customerPanel(owner, customer);
    expect(full.sections.map((section) => section.id)).toEqual([
      'core.customer.overview',
      'crm.customer.relationship',
      'projects.customer.projects',
    ]);
    const forMember = await panel.customerPanel(member, customer);
    expect(forMember.sections.find((s) => s.id === 'projects.customer.projects')?.content?.rows).toHaveLength(
      1,
    );

    // No plan rows and no allow all switch: every app is locked, so only the Core section is left.
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    clearEntitlementsCache(org.orgId);
    const locked = await panel.customerPanel(owner, customer);
    expect(locked.sections.map((section) => section.id)).toEqual(['core.customer.overview']);
  });
});

const NONE = { roles: [], placed: [], warehouses: [] };

describe.skipIf(!ready)('warehouse roles for a client', () => {
  let pool: pg.Pool;
  let viewer: typeof import('./viewer');
  let seeded: { org: string; user: string; client: string; other: string } | null = null;

  beforeAll(async () => {
    viewer = await import('./viewer');
    pool = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 2 });
    const ok = await pool.query("select to_regclass('wms.user_clients') is not null as ok");
    if (ok.rows[0]?.ok !== true) return;
    const found = await pool.query(`
      select t.org_id::text as org, p.user_id::text as "user", uc.client_id::text as client,
             (select c.id::text from wms.clients c where c.id::text <> uc.client_id::text limit 1) as other
        from wms.user_profiles p
        join wms.user_clients uc on uc.user_id::text = p.user_id::text
        join core.wms_tenants t on t.schema_name = 'wms' and t.status = 'active'
       where p.all_clients = false
       limit 1`);
    seeded = found.rows[0] ?? null;
  });

  afterAll(async () => {
    await pool?.end();
  });

  it('grants the role for a client in the person list and nothing for another client', async (test) => {
    if (!seeded?.other) return test.skip();
    const who = { orgId: seeded.org, userId: seeded.user };
    const mine = await viewer.wmsClientAssignments(who, 'wms', seeded.client);
    expect(mine.roles.length).toBeGreaterThan(0);
    for (const assignment of mine.roles)
      expect(assignment).toMatchObject({ app: 'wms', scopes: { client: [seeded.client] } });
    // Each role is placed in the warehouses the person reaches in the warehouse app, and only those.
    const linked = await pool.query(
      'select warehouse_id::text as id from wms.user_warehouses where user_id::text = $1',
      [seeded.user],
    );
    expect([...mine.warehouses].sort()).toEqual(linked.rows.map((row) => row.id as string).sort());
    for (const assignment of mine.placed)
      expect(assignment.scopes).toEqual({ client: [seeded.client], warehouse: mine.warehouses });
    expect(await viewer.wmsClientAssignments(who, 'wms', seeded.other)).toEqual(NONE);
  });

  it('gives a warehouse admin the customer section for a client, through the resolver', async (test) => {
    const admin = await pool.query(
      "select p.user_id::text as id from wms.user_profiles p where p.legacy_role = 'admin' and p.all_clients limit 1",
    );
    if (!seeded || !admin.rows[0]) return test.skip();
    const { panelActor, panelTenant, resolvePanel } = await import('@kitstak/capabilities/entity-panel');
    const who = { orgId: seeded.org, userId: admin.rows[0].id as string };
    const sections = (client: string) =>
      viewer.wmsClientAssignments(who, 'wms', seeded!.client).then(({ roles }) =>
        resolvePanel({
          tenant: panelTenant(seeded!.org, { projects: 'full', wms: 'full' }, []),
          user: panelActor(who, [templateAssignment('projects', 'projects.member')!, ...roles]),
          host: 'projects',
          entity: 'customer',
          record: { orgId: seeded!.org, scopes: { wms: { client } } },
        }).map((section) => section.id),
      );
    expect(await sections(seeded.client)).toEqual(['wms.customer.warehouse']);
    // The role was read for one client and does not carry to another.
    expect(await sections(seeded.other)).toEqual([]);
  });

  it('bounds Core warehouse roles by the warehouse profile and client list', async (test) => {
    if (!seeded?.other) return test.skip();
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'wms');
    const who = { orgId: seeded.org, userId: seeded.user };
    // Whatever Core says, a client outside the person's warehouse client list grants nothing.
    expect(await viewer.wmsClientAssignments(who, 'wms', seeded.other)).toEqual(NONE);
    // No warehouse profile at all: nothing, before any Core role is read.
    const stranger = { orgId: seeded.org, userId: '00000000-0000-4000-8000-000000000000' };
    expect(await viewer.wmsClientAssignments(stranger, 'wms', seeded.client)).toEqual(NONE);
    // A deactivated warehouse user gets nothing either.
    await pool.query('update wms.users set is_active = false where id::text = $1', [seeded.user]);
    try {
      expect(await viewer.wmsClientAssignments(who, 'wms', seeded.client)).toEqual(NONE);
    } finally {
      await pool.query('update wms.users set is_active = true where id::text = $1', [seeded.user]);
    }
    vi.unstubAllEnvs();
  });

  it('grants nothing to a person with no warehouse link, and reads orders only in their warehouses', async (test) => {
    if (!seeded) return test.skip();
    const who = { orgId: seeded.org, userId: seeded.user };
    const mine = await viewer.wmsClientAssignments(who, 'wms', seeded.client);
    if (mine.warehouses.length === 0) return test.skip();
    const { customerWarehouse } = await import('../customer360');
    const ctx = { ...who, orgSlug: 'x', memberRole: 'member' } as unknown as DomainContext;
    const client = { id: seeded.client, code: '' };
    const all = await customerWarehouse(ctx, client, { recentOrders: false });
    const none = await customerWarehouse(ctx, client, {
      recentOrders: true,
      orderWarehouses: [],
      receiptWarehouses: [],
    });
    const inMine = await customerWarehouse(ctx, client, {
      recentOrders: false,
      orderWarehouses: mine.warehouses,
      receiptWarehouses: mine.warehouses,
    });
    if (!all || !none || !inMine) return test.skip();
    expect(none).toMatchObject({ openOrders: 0, openReceipts: 0, recentOrders: [] });
    expect(inMine.openOrders).toBeLessThanOrEqual(all.openOrders);
    // Without a link the person reaches no warehouse, whatever their role.
    const held = await pool.query(
      'delete from wms.user_warehouses where user_id::text = $1 returning user_id, warehouse_id',
      [seeded.user],
    );
    try {
      const admin = await pool.query(
        "select legacy_role = 'admin' as admin from wms.user_profiles where user_id::text = $1",
        [seeded.user],
      );
      if (admin.rows[0]?.admin !== true)
        expect(await viewer.wmsClientAssignments(who, 'wms', seeded.client)).toEqual(NONE);
    } finally {
      for (const row of held.rows)
        await pool.query('insert into wms.user_warehouses (user_id, warehouse_id) values ($1, $2)', [
          row.user_id,
          row.warehouse_id,
        ]);
    }
  });

  it('grants nothing to a person with no warehouse profile', async (test) => {
    if (!seeded) return test.skip();
    const who = { orgId: seeded.org, userId: '00000000-0000-4000-8000-000000000000' };
    expect(await viewer.wmsClientAssignments(who, 'wms', seeded.client)).toEqual(NONE);
  });
});
