/**
 * The customer panel in Projects (UX-09, T-25): which sections one person gets, and that a section they do not
 * get is never read. The reads are faked; the plan, switches and roles go through the real resolver.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { panelTenant } from '@kitstak/capabilities/entity-panel';
import { templateAssignment } from '@kitstak/db/member-roles';
import type { ModuleAccess } from '@kitstak/entitlements';
import type { RoleAssignment } from '@kitstak/permissions';
import type { DomainContext } from '@/server/domain/_shared';

const ORG = '11111111-1111-4111-8111-111111111111';
const CUSTOMER = '22222222-2222-4222-8222-222222222222';
const CLIENT = 'client-1';
const role = (app: 'core' | 'crm' | 'wms' | 'projects', id: string) =>
  templateAssignment(app, id, app === 'wms' ? { warehouse: 'all', client: 'all' } : undefined)!;

type Access = Record<'crm' | 'wms' | 'projects' | 'pulse' | 'crew' | 'ledger', ModuleAccess>;
const FULL: Access = {
  crm: 'full',
  wms: 'full',
  projects: 'full',
  pulse: 'full',
  crew: 'full',
  ledger: 'full',
};

const state = vi.hoisted(() => ({
  access: {} as Record<string, string>,
  switches: [] as [string, boolean][],
  crm: [] as unknown[],
  wms: [] as unknown[],
  customer: null as Record<string, unknown> | null,
  warehouse: null as { schema: string; client: string } | null,
  projects: [] as { id: string; key: string; name: string; status: string; role: string }[],
}));
const reads = vi.hoisted(() => ({
  crmSection: vi.fn(),
  wmsSection: vi.fn(),
  wmsClientAssignments: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/server/db', () => ({ db: {} }));
vi.mock('./customer-reads', async (original) => ({
  ...(await original<typeof import('./customer-reads')>()),
  label: (value: string) => value,
  customerProjects: async () => state.projects,
  readCustomer: async () => state.customer,
  warehouseClient: async () => state.warehouse,
  crmSection: reads.crmSection,
  wmsSection: reads.wmsSection,
}));
vi.mock('./viewer', async (original) => ({
  ...(await original<typeof import('./viewer')>()),
  panelOrg: async (orgId: string) => panelTenant(orgId, state.access as Access, state.switches),
  crmAssignments: async () => state.crm,
  wmsClientAssignments: reads.wmsClientAssignments,
}));

const { customerPanel } = await import('./customer');

const WAREHOUSES = ['w1', 'w2'];
/** What the warehouse read returns: the roles, and the same roles placed in the person's warehouses. */
const reachOf = (roles: readonly RoleAssignment[], placedIn: readonly string[] = WAREHOUSES) => ({
  roles,
  placed: roles.map((a) => ({ ...a, scopes: { client: [CLIENT], ...a.scopes, warehouse: placedIn } })),
  warehouses: WAREHOUSES,
});

const ctx = (over: Partial<DomainContext> = {}): DomainContext => ({
  orgId: ORG,
  orgSlug: 'acme',
  userId: 'user-1',
  userName: 'Ada',
  orgRole: 'owner',
  coreAssignments: [role('core', 'core.owner')],
  actorKind: 'user',
  ...over,
});
const section = async (id: string, over?: Partial<DomainContext>) =>
  (await customerPanel(ctx(over), CUSTOMER)).sections.find((s) => s.id === id);
const idsOf = async (over?: Partial<DomainContext>) =>
  (await customerPanel(ctx(over), CUSTOMER)).sections.map((s) => s.id);

beforeEach(() => {
  vi.clearAllMocks();
  state.access = { ...FULL };
  state.switches = [];
  state.crm = [role('crm', 'crm.owner')];
  state.wms = [role('wms', 'wms.admin')];
  state.customer = {
    id: CUSTOMER,
    org_id: ORG,
    code: 'ACME',
    name: 'Acme Outdoor',
    status: 'Active',
    contact_name: 'Sam Lee',
    contact_email: null,
  };
  state.warehouse = { schema: 'wms_x', client: CLIENT };
  state.projects = [
    { id: 'p1', key: 'ORN', name: 'Orion launch', status: 'active', role: 'owner' },
    { id: 'p2', key: 'KIT', name: 'Kitting line', status: 'active', role: 'viewer' },
  ];
  reads.wmsClientAssignments.mockImplementation(async () => reachOf(state.wms as RoleAssignment[]));
  reads.crmSection.mockResolvedValue({
    facts: [{ label: 'Account', value: 'Acme' }],
    href: 'https://crm.test/a',
  });
  reads.wmsSection.mockResolvedValue({
    facts: [{ label: 'Open orders', value: '3' }],
    href: 'https://wms.test/c',
  });
});

describe('customer panel in Projects', () => {
  it('shows every section with its actions at full access', async () => {
    const panel = await customerPanel(ctx(), CUSTOMER);
    expect(panel.subject).toEqual({ kind: 'customer', name: 'Acme Outdoor', code: 'ACME', status: 'Active' });
    expect(panel.sections.map((s) => [s.id, s.access])).toEqual([
      ['core.customer.overview', 'full'],
      ['crm.customer.relationship', 'full'],
      ['wms.customer.warehouse', 'full'],
      ['projects.customer.projects', 'full'],
    ]);
    expect(panel.sections[0]!.content?.facts).toEqual([
      { label: 'Code', value: 'ACME' },
      { label: 'Status', value: 'Active' },
      { label: 'Contact', value: 'Sam Lee' },
    ]);
    expect((await section('wms.customer.warehouse'))!.actions.map((a) => a.id)).toEqual(['edit']);
    expect((await section('crm.customer.relationship'))!.actions.map((a) => a.id)).toEqual(['edit']);
  });

  it('a locked app adds nothing and is never read', async () => {
    for (const app of ['crm', 'wms'] as const) {
      state.access = { ...FULL, [app]: 'locked' };
      expect(await idsOf()).not.toContain(
        app === 'crm' ? 'crm.customer.relationship' : 'wms.customer.warehouse',
      );
    }
    state.access = { ...FULL, crm: 'locked', wms: 'locked' };
    vi.clearAllMocks();
    reads.wmsClientAssignments.mockImplementation(async () => reachOf(state.wms as RoleAssignment[]));
    expect(await idsOf()).toEqual(['core.customer.overview', 'projects.customer.projects']);
    expect(reads.crmSection).not.toHaveBeenCalled();
    expect(reads.wmsSection).not.toHaveBeenCalled();
  });

  it('a view only app adds a read only section with no action', async () => {
    state.access = { ...FULL, crm: 'read_only', wms: 'read_only' };
    for (const id of ['crm.customer.relationship', 'wms.customer.warehouse']) {
      const found = await section(id);
      expect(found).toMatchObject({ access: 'read_only', actions: [] });
      expect(found!.content).not.toBeNull();
    }
    expect((await section('projects.customer.projects'))!.access).toBe('full');
  });

  it('Projects itself view only makes the sections it shows through an integration read only', async () => {
    state.access = { ...FULL, projects: 'read_only' };
    expect(await section('crm.customer.relationship')).toMatchObject({ access: 'read_only', actions: [] });
    expect(await section('projects.customer.projects')).toMatchObject({ access: 'read_only', actions: [] });
  });

  it('a person without the role in an app does not get its section, and it is never read', async () => {
    state.crm = [];
    state.wms = [];
    expect(await idsOf()).toEqual(['core.customer.overview', 'projects.customer.projects']);
    expect(reads.crmSection).not.toHaveBeenCalled();
    expect(reads.wmsSection).not.toHaveBeenCalled();
  });

  it('a role without the permission does not get the section or the action', async () => {
    const viewer = role('wms', 'wms.viewer');
    state.wms = [{ ...viewer, permissions: viewer.permissions.filter((p) => p !== 'wms.clients.view') }];
    expect(await idsOf()).not.toContain('wms.customer.warehouse');
    // The ship to customers list is another screen: its right does not open the client.
    state.wms = [{ ...viewer, permissions: ['wms.customers.view'] }];
    expect(await idsOf()).not.toContain('wms.customer.warehouse');
    state.wms = [{ ...viewer, permissions: ['wms.clients.view'] }];
    expect(await section('wms.customer.warehouse')).toMatchObject({ access: 'full', actions: [] });
    state.crm = [{ ...role('crm', 'crm.viewer'), permissions: ['crm.boards.read'] }];
    expect(await idsOf()).not.toContain('crm.customer.relationship');
  });

  it('shows warehouse orders and receipts only with the warehouse permission for each', async () => {
    const custom = (permissions: string[]): RoleAssignment => ({
      app: 'wms',
      role: 'custom',
      permissions,
      scopes: { client: [CLIENT] },
    });
    await section('wms.customer.warehouse');
    expect(reads.wmsSection).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), {
      orders: ['w1', 'w2'],
      receipts: ['w1', 'w2'],
    });
    state.wms = [custom(['wms.clients.view'])];
    await section('wms.customer.warehouse');
    expect(reads.wmsSection).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), {
      orders: [],
      receipts: [],
    });
    state.wms = [custom(['wms.clients.view', 'wms.purchase_orders.view'])];
    await section('wms.customer.warehouse');
    expect(reads.wmsSection).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), {
      orders: [],
      receipts: ['w1', 'w2'],
    });
  });

  it('counts orders only in the warehouses where the role is placed', async () => {
    const roles: RoleAssignment[] = [
      {
        app: 'wms',
        role: 'custom',
        permissions: ['wms.clients.view', 'wms.shipment_orders.view'],
        scopes: { client: [CLIENT] },
      },
    ];
    reads.wmsClientAssignments.mockImplementation(async () => reachOf(roles, ['w2']));
    await section('wms.customer.warehouse');
    expect(reads.wmsSection).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), {
      orders: ['w2'],
      receipts: [],
    });
  });

  it('a warehouse role limited to another client does not get the section', async () => {
    const scoped = (client: string): RoleAssignment => ({
      app: 'wms',
      role: 'custom',
      permissions: ['wms.clients.view'],
      scopes: { warehouse: 'all', client: [client] },
    });
    state.wms = [scoped('client-2')];
    expect(await idsOf()).not.toContain('wms.customer.warehouse');
    state.wms = [scoped(CLIENT)];
    expect(await idsOf()).toContain('wms.customer.warehouse');
  });

  it('never accepts a CRM or warehouse role from the request context', async () => {
    state.crm = [];
    state.wms = [];
    const forged = [role('core', 'core.owner'), role('crm', 'crm.owner'), role('wms', 'wms.admin')];
    state.projects = [];
    expect(await idsOf({ coreAssignments: forged, assignments: forged })).toEqual(['core.customer.overview']);
  });

  it('a customer with no warehouse client has no warehouse section and reads no warehouse role', async () => {
    state.warehouse = null;
    expect(await idsOf()).not.toContain('wms.customer.warehouse');
    expect(reads.wmsClientAssignments).not.toHaveBeenCalled();
    expect(reads.wmsSection).not.toHaveBeenCalled();
  });

  it('an app or an integration switched off adds nothing', async () => {
    state.switches = [['wms.app', false]];
    expect(await idsOf()).not.toContain('wms.customer.warehouse');
    state.switches = [['projects.crm.deals', false]];
    expect(await idsOf()).not.toContain('crm.customer.relationship');
  });

  it('a Projects guest with no organization read gets nothing', async () => {
    state.crm = [];
    state.wms = [];
    state.projects = [];
    expect(await idsOf({ orgRole: 'guest', coreAssignments: [] })).toEqual([]);
  });

  it('an app with nothing for the customer is left out, and a failed read keeps its tab', async () => {
    reads.crmSection.mockResolvedValue(null);
    reads.wmsSection.mockRejectedValue(new Error('warehouse is away'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const panel = await customerPanel(ctx(), CUSTOMER);
    expect(panel.sections.map((s) => s.id)).toEqual([
      'core.customer.overview',
      'wms.customer.warehouse',
      'projects.customer.projects',
    ]);
    expect(panel.sections[1]).toMatchObject({ content: null, actions: [] });
    error.mockRestore();
  });

  it('lists only the projects the person has a role on, and offers no project section without one', async () => {
    const found = await section('projects.customer.projects');
    expect(found!.content).toEqual({
      facts: [{ label: 'Projects', value: '2' }],
      rows: [
        { id: 'p1', title: 'Orion launch', detail: 'ORN · Active', href: '/p/ORN' },
        { id: 'p2', title: 'Kitting line', detail: 'KIT · Active', href: '/p/KIT' },
      ],
    });
    expect(found!.actions.map((a) => a.id)).toEqual(['create']);
    expect((await section('projects.customer.projects', { orgRole: 'viewer' }))!.actions).toEqual([]);
    state.projects = [];
    expect(await idsOf()).not.toContain('projects.customer.projects');
  });

  it('a customer that is not in the organization is not found and nothing else is read', async () => {
    state.customer = null;
    await expect(customerPanel(ctx(), CUSTOMER)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(reads.wmsClientAssignments).not.toHaveBeenCalled();
    expect(reads.crmSection).not.toHaveBeenCalled();
  });
});
