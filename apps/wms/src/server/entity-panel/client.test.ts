/**
 * The client panel in the WMS (UX-09, T-25): which sections one person gets, and that a section they do not
 * get is never read. The warehouse reads, the database and the sibling bridges are stand ins; the plan,
 * switches, roles and scopes go through the real viewer and the real resolver.
 */
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { templateAssignment } from '@kitstak/db/member-roles';
import type { RoleAssignment } from '@kitstak/permissions';
import type { AppDb } from '@/server/api/db';
import { notFoundError } from '@/server/api/errors';
import type { AuthContext } from '@/server/auth/context';

const ORG = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const CLIENT = '33333333-3333-4333-8333-333333333333';
const OPEN = '44444444-4444-4444-8444-444444444444';
const OLD = '55555555-5555-4555-8555-555555555555';

type Level = 'full' | 'read_only' | 'locked';
const state = vi.hoisted(() => ({
  access: {} as Record<string, string>,
  switches: [] as { capability: string; enabled: boolean }[],
  member: 'member' as string | null,
  grants: [] as { app: string; template: string }[],
  accounts: [] as { id: string; board_id: string; name: string; slug: string }[],
  asked: [] as string[],
}));
const reads = vi.hoisted(() => ({
  loadClient: vi.fn(),
  clientKpis: vi.fn(),
  resolveLedgerAccess: vi.fn(),
  getCustomerBalance: vi.fn(),
  listOpenInvoices: vi.fn(),
  projectViewer: vi.fn(),
  getClientProjects: vi.fn(),
  resolvePulseAccess: vi.fn(),
  getClientPulse: vi.fn(),
}));

vi.mock('@/server/repositories/clients', () => ({
  loadClient: reads.loadClient,
  clientKpis: reads.clientKpis,
}));
vi.mock('@kitstak/entitlements/dev', async (original) => ({
  ...(await original<typeof import('@kitstak/entitlements/dev')>()),
  offlineEntitlements: () => false,
}));
vi.mock('@kitstak/entitlements', async (original) => ({
  ...(await original<typeof import('@kitstak/entitlements')>()),
  getModuleAccess: async (_db: unknown, _org: string, app: string, capability?: string) =>
    state.switches.some((row) => row.capability === capability && !row.enabled)
      ? 'locked'
      : (state.access[app] ?? 'locked'),
}));
vi.mock('@kitstak/ledger-bridge', async (original) => ({
  ...(await original<typeof import('@kitstak/ledger-bridge')>()),
  resolveLedgerAccess: reads.resolveLedgerAccess,
  getCustomerBalance: reads.getCustomerBalance,
  listOpenInvoices: reads.listOpenInvoices,
}));
vi.mock('@kitstak/pm-bridge', async (original) => ({
  ...(await original<typeof import('@kitstak/pm-bridge')>()),
  projectViewer: reads.projectViewer,
}));
vi.mock('@kitstak/pulse-bridge', async (original) => ({
  ...(await original<typeof import('@kitstak/pulse-bridge')>()),
  resolvePulseAccess: reads.resolvePulseAccess,
}));
vi.mock('@/server/ledger/bridge', () => ({ ledgerUrl: () => 'http://ledger.test' }));
vi.mock('@/server/projects/bridge', () => ({ getClientProjects: reads.getClientProjects }));
vi.mock('@/server/pulse/bridge', () => ({ getClientPulse: reads.getClientPulse }));
vi.mock('@/server/crm/accounts', async () => ({
  LIVE_ACCOUNT: (await import('drizzle-orm')).sql`true`,
  crmUrl: () => 'http://crm.test',
  crmAccountUrl: (base: string, slug: string, board: string, item: string) =>
    `${base}/${slug}/boards/${board}?item=${item}`,
}));

const { clientPanel } = await import('./client');

const dialect = new PgDialect();
const db = {
  execute: async (query: SQL) => {
    const { sql: text, params } = dialect.sqlToQuery(query);
    if (text.includes('to_regclass')) return { rows: [{ ok: true }] };
    if (!params.includes(ORG)) throw new Error('not scoped');
    if (text.includes('core.capability_settings')) return { rows: state.switches };
    if (text.includes('crm.customer_links')) {
      state.asked.push('crm accounts');
      return { rows: state.accounts };
    }
    if (text.includes('member_roles'))
      return {
        rows: state.grants
          .filter((grant) => params.includes(grant.app))
          .map((grant) => ({ ...grant, scopes: {}, permissions: null })),
      };
    if (text.includes('core.member')) return { rows: state.member ? [{ role: state.member }] : [] };
    if (text.includes('select metadata from core.organization')) return { rows: [{ metadata: null }] };
    throw new Error('unexpected statement: ' + text);
  },
} as unknown as AppDb;

/** The warehouse's own roles carry no scope; Core roles do. */
const legacy = (id: string): RoleAssignment => {
  const { scopes: _scopes, ...rest } = templateAssignment('wms', id, { warehouse: 'all', client: 'all' })!;
  return rest;
};
const auth = (assignments: readonly RoleAssignment[], keys: readonly string[] = ['settings.clients.edit']) =>
  ({
    user: { id: USER, orgId: ORG },
    scope: { warehouseIds: ['wh-1'], clientIds: [CLIENT] },
    viewScope: { warehouseIds: ['wh-1'], clientIds: [CLIENT] },
    permissions: new Set(keys),
    assignments,
  }) as unknown as AuthContext;
const admin = () => auth([legacy('wms.admin')]);
type Panel = Awaited<ReturnType<typeof clientPanel>>;
const ids = (panel: Panel) => panel.sections.map((s) => s.id);
const section = (panel: Panel, id: string) => panel.sections.find((s) => s.id === id);
const facts = (panel: Panel, id: string) =>
  Object.fromEntries((section(panel, id)?.content?.facts ?? []).map((f) => [f.label, f.value]));
const project = (id: string, key: string, archived = false) => ({
  id,
  key,
  name: key + ' work',
  status: 'on_track',
  archived,
  url: `http://projects.test/p/${key}`,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const full: Record<string, Level> = Object.fromEntries(
    ['crm', 'wms', 'projects', 'pulse', 'crew', 'ledger'].map((app) => [app, 'full' as const]),
  );
  state.access = full;
  state.switches = [];
  state.member = 'member';
  state.grants = [];
  state.accounts = [{ id: 'acc-1', board_id: 'board-1', name: 'Acme account', slug: 'acme' }];
  state.asked = [];
  reads.loadClient.mockResolvedValue({
    id: CLIENT,
    name: 'Acme',
    officialName: 'Acme LLC',
    code: 'ACME',
    status: 'Active',
    contactName: 'Maya Chen',
    contactEmail: '',
    phone: '',
  });
  reads.clientKpis.mockResolvedValue({ openOrders: 3, inventoryUnits: 1500, openPos: 1, products: 12 });
  reads.resolveLedgerAccess.mockResolvedValue({
    assignments: [templateAssignment('ledger', 'ledger.bookkeeper')],
  });
  reads.getCustomerBalance.mockResolvedValue({
    available: true,
    moneyHidden: false,
    balanceCents: '1240050',
    pastDueCents: '-500',
    openCount: 1,
  });
  reads.listOpenInvoices.mockResolvedValue({
    available: true,
    moneyHidden: false,
    invoices: [
      { id: 'inv-1', number: 'INV-1', dueDate: '2026-12-22', balanceCents: '1240050', daysPastDue: 1 },
    ],
  });
  reads.projectViewer.mockResolvedValue({ role: 'member' });
  reads.getClientProjects.mockResolvedValue({
    available: true,
    projectsUrl: 'http://projects.test',
    projects: [project(OPEN, 'OPEN'), project(OLD, 'OLD', true)],
  });
  reads.resolvePulseAccess.mockResolvedValue({ canRead: true, seesMoney: true });
  reads.getClientPulse.mockResolvedValue({
    available: true,
    moneyHidden: false,
    client: { id: 'pc-1', name: 'Acme', url: 'http://pulse.test/clients/pc-1' },
    period: {
      from: '2026-11-24',
      to: '2026-12-23',
      revenueCents: 900000,
      costCents: 600000,
      profitCents: 300000,
    },
    openJobs: 2,
    jobs: [{ id: 'job-1', name: 'Holiday kits', number: 'J-1', url: 'http://pulse.test/jobs/J-1' }],
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('the client panel in the WMS', () => {
  it('shows a person with every right each app that knows the client, with links and actions', async () => {
    const panel = await clientPanel(db, admin(), CLIENT);
    expect(panel.subject).toEqual({ kind: 'customer', name: 'Acme', code: 'ACME', status: 'Active' });
    expect(ids(panel)).toEqual([
      'core.customer.overview',
      'crm.customer.relationship',
      'wms.customer.warehouse',
      'projects.customer.projects',
      'ledger.customer.financials',
      'pulse.customer.profit',
    ]);
    expect(facts(panel, 'core.customer.overview')).toEqual({
      Name: 'Acme LLC',
      Code: 'ACME',
      Status: 'Active',
      Contact: 'Maya Chen',
    });
    expect(facts(panel, 'wms.customer.warehouse')).toEqual({
      'Open orders': '3',
      'Units on hand': '1,500',
      'Open purchase orders': '1',
      Products: '12',
    });
    expect(facts(panel, 'crm.customer.relationship')).toEqual({ Account: 'Acme account' });
    expect(facts(panel, 'ledger.customer.financials')).toEqual({
      Balance: '$12,400.50',
      'Past due': '($5.00)',
      'Open invoices': '1',
    });
    expect(section(panel, 'ledger.customer.financials')?.content?.rows?.[0]?.detail).toBe(
      '$12,400.50 · 1 day past due',
    );
    expect(facts(panel, 'pulse.customer.profit')).toMatchObject({
      Period: 'Nov 24, 2026 to Dec 23, 2026',
      Profit: '$3,000.00',
    });
    expect(section(panel, 'projects.customer.projects')?.content?.rows?.map((r) => r.title)).toEqual([
      'OPEN work',
    ]);
    expect(panel.actionLinks).toEqual({
      'crm.customer.relationship/edit': 'http://crm.test/acme/boards/board-1?item=acc-1',
      'wms.customer.warehouse/edit': `/clients/${CLIENT}`,
      'projects.customer.projects/create': `http://projects.test/projects/new?customer=${CLIENT}&name=Acme`,
      'ledger.customer.financials/invoice': `http://ledger.test/invoices/new?customer=${CLIENT}`,
    });
  });

  it('shows a person with no role elsewhere only the client, and reads nothing else', async () => {
    state.member = null;
    reads.resolveLedgerAccess.mockResolvedValue({ assignments: [] });
    reads.resolvePulseAccess.mockResolvedValue({ canRead: true, seesMoney: false });
    reads.projectViewer.mockResolvedValue(null);
    const panel = await clientPanel(db, admin(), CLIENT);
    expect(ids(panel)).toEqual(['wms.customer.warehouse']);
    expect(state.asked).toEqual([]);
    expect(reads.getCustomerBalance).not.toHaveBeenCalled();
    expect(reads.getClientPulse).not.toHaveBeenCalled();
    expect(JSON.stringify(panel)).not.toMatch(/12,400|3,000|OPEN work|Acme account/);
  });

  it('does not find a client outside the person client list', async () => {
    reads.loadClient.mockRejectedValue(notFoundError('Client'));
    await expect(clientPanel(db, admin(), CLIENT)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(reads.resolveLedgerAccess).not.toHaveBeenCalled();
  });

  it('keeps a Core warehouse role inside its own clients', async () => {
    const role = (client: string) =>
      auth([templateAssignment('wms', 'wms.admin', { warehouse: ['wh-1'], client: [client] })!]);
    expect(ids(await clientPanel(db, role(CLIENT), CLIENT))).toContain('wms.customer.warehouse');
    expect(ids(await clientPanel(db, role(OPEN), CLIENT))).not.toContain('wms.customer.warehouse');
    expect(reads.clientKpis).toHaveBeenCalledTimes(1);
  });

  it('offers no edit to a person who cannot edit clients', async () => {
    const panel = await clientPanel(db, auth([legacy('wms.admin')], []), CLIENT);
    expect(section(panel, 'wms.customer.warehouse')?.actions).toEqual([]);
    expect(panel.actionLinks).not.toHaveProperty('wms.customer.warehouse/edit');
  });

  it('asks nothing of a locked app, and offers no action in a view only one', async () => {
    state.access = { ...state.access, crm: 'locked', ledger: 'locked', pulse: 'locked', projects: 'locked' };
    expect(ids(await clientPanel(db, admin(), CLIENT))).toEqual([
      'core.customer.overview',
      'wms.customer.warehouse',
    ]);
    expect(state.asked).toEqual([]);
    for (const read of ['resolveLedgerAccess', 'resolvePulseAccess', 'getClientProjects'] as const)
      expect(reads[read]).not.toHaveBeenCalled();
    state.access = { ...state.access, ledger: 'read_only' };
    const panel = await clientPanel(db, admin(), CLIENT);
    expect(section(panel, 'ledger.customer.financials')?.actions).toEqual([]);
    expect(panel.actionLinks).not.toHaveProperty('ledger.customer.financials/invoice');
  });

  it('leaves out profit when the organization turned it off for the WMS', async () => {
    state.switches = [{ capability: 'wms.pulse.profit', enabled: false }];
    expect(ids(await clientPanel(db, admin(), CLIENT))).not.toContain('pulse.customer.profit');
    expect(reads.getClientPulse).not.toHaveBeenCalled();
  });

  it('leaves out the CRM accounts when the organization turned them off for the WMS', async () => {
    state.switches = [{ capability: 'wms.crm.accounts', enabled: false }];
    const panel = await clientPanel(db, admin(), CLIENT);
    expect(ids(panel)).not.toContain('crm.customer.relationship');
    expect(panel.actionLinks).not.toHaveProperty('crm.customer.relationship/edit');
    expect(state.asked).toEqual([]);
  });

  it('leaves out a section whose app has nothing for the client or hides money', async () => {
    state.accounts = [];
    reads.getCustomerBalance.mockResolvedValue({ available: true, moneyHidden: true });
    reads.getClientPulse.mockResolvedValue({ available: true, moneyHidden: true, client: null });
    reads.getClientProjects.mockResolvedValue({ available: true, projectsUrl: '', projects: [] });
    expect(ids(await clientPanel(db, admin(), CLIENT))).toEqual([
      'core.customer.overview',
      'wms.customer.warehouse',
    ]);
  });

  it('grants nothing when a role cannot be read, and says so when a balance cannot', async () => {
    reads.resolvePulseAccess.mockRejectedValue(new Error('away'));
    reads.getCustomerBalance.mockResolvedValue({ available: false, reason: 'error' });
    const panel = await clientPanel(db, admin(), CLIENT);
    expect(ids(panel)).not.toContain('pulse.customer.profit');
    expect(section(panel, 'ledger.customer.financials')).toMatchObject({ content: null, actions: [] });
  });

  it('reads the Core role rows once the organization is on Core roles, not the membership', async () => {
    vi.stubEnv('KITSTAK_CORE_ROLE_APPS', 'core,crm');
    state.member = 'owner';
    const before = ids(await clientPanel(db, admin(), CLIENT));
    expect(before).not.toContain('core.customer.overview');
    expect(before).not.toContain('crm.customer.relationship');
    state.grants = [
      { app: 'core', template: 'core.member' },
      { app: 'crm', template: 'crm.viewer' },
    ];
    const panel = await clientPanel(db, admin(), CLIENT);
    expect(ids(panel)).toEqual(
      expect.arrayContaining(['core.customer.overview', 'crm.customer.relationship']),
    );
    expect(section(panel, 'crm.customer.relationship')?.actions).toEqual([]);
  });
});
