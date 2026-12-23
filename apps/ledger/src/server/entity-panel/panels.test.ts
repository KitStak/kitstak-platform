/**
 * The customer and vendor panels in Ledger (UX-09, T-25): which sections one person gets, and that a section
 * they do not get is never read. Ledger's record reads, the database and the sibling bridges are stand ins;
 * the plan, switches and roles go through the real viewer and the real resolver.
 */
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { templateAssignment } from '@kitstak/db/member-roles';
import type { LedgerAccess } from '@kitstak/ledger-bridge/types';
import type { DomainContext } from '@/server/domain/_shared';
import { DomainError } from '@/server/errors';

const ORG = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const CUSTOMER = '33333333-3333-4333-8333-333333333333';
const VENDOR = '44444444-4444-4444-8444-444444444444';
const PROJECT_A = '55555555-5555-4555-8555-555555555555';
const PROJECT_B = '66666666-6666-4666-8666-666666666666';

type Level = 'full' | 'read_only' | 'locked';
type App = 'crm' | 'wms' | 'projects' | 'pulse' | 'crew' | 'ledger';

const state = vi.hoisted(() => ({
  access: {} as Record<string, 'full' | 'read_only' | 'locked'>,
  switches: [] as { capability: string; enabled: boolean }[],
  member: 'member' as string | null,
  systemReads: [] as string[],
}));
const reads = vi.hoisted(() => ({
  getCustomer: vi.fn(),
  getVendor: vi.fn(),
  agingReport: vi.fn(),
  vendorMoney: vi.fn(),
  resolvePulseAccess: vi.fn(),
  getClientProfit: vi.fn(),
  projectViewer: vi.fn(),
  listLinkedWork: vi.fn(),
}));

vi.mock('@/server/domain/customers', () => ({ getCustomer: reads.getCustomer }));
vi.mock('@/server/domain/vendors', () => ({ getVendor: reads.getVendor }));
vi.mock('@/server/domain/aging-reads', () => ({ agingReport: reads.agingReport }));
vi.mock('@/server/domain/payables-reads', () => ({ vendorMoney: reads.vendorMoney }));
vi.mock('@/server/entitlements', async () => {
  const { siblingLevel } = await import('@kitstak/entitlements/sibling');
  return {
    orgLedgerAccess: async () => state.access.ledger ?? 'locked',
    orgSiblingLevel: async (_org: string, app: string, use: 'read' | 'write') =>
      siblingLevel(state.access[app] ?? 'locked', use),
  };
});
vi.mock('@/server/db', () => {
  const dialect = new PgDialect();
  return {
    db: {
      execute: async (query: SQL) => {
        const text = dialect.sqlToQuery(query).sql;
        if (text.includes('core.capability_settings')) return { rows: state.switches };
        if (text.includes('core.member')) return { rows: state.member ? [{ role: state.member }] : [] };
        throw new Error('unexpected statement: ' + text);
      },
    },
  };
});
vi.mock('@/server/db/scope', () => ({
  scoped: <F>(fn: F) => fn,
  asSystem: (reason: string, run: () => unknown) => {
    state.systemReads.push(reason);
    return run();
  },
}));
vi.mock('@/server/env', () => ({
  appUrls: () => ({ projects: 'http://projects.test', pulse: 'http://pulse.test' }),
}));
vi.mock('@kitstak/pulse-bridge', async (original) => ({
  ...(await original<typeof import('@kitstak/pulse-bridge')>()),
  resolvePulseAccess: reads.resolvePulseAccess,
  getClientProfit: reads.getClientProfit,
}));
vi.mock('@kitstak/pm-bridge', async (original) => ({
  ...(await original<typeof import('@kitstak/pm-bridge')>()),
  projectViewer: reads.projectViewer,
  listLinkedWork: reads.listLinkedWork,
}));

const { customerPanel, vendorPanel } = await import('./panels');
const { projectsSection } = await import('./sibling-reads');

const ctx: DomainContext = {
  orgId: ORG,
  orgSlug: 'acme',
  userId: USER,
  userName: 'Pat',
  orgRole: 'member',
  actorKind: 'user',
};
const FULL: Record<App, Level> = {
  crm: 'full',
  wms: 'full',
  projects: 'full',
  pulse: 'full',
  crew: 'full',
  ledger: 'full',
};
const role = (id: string) => templateAssignment('ledger', id)!;
/** Only `assignments` is read by the panel. */
const ledger = (...ids: string[]): LedgerAccess =>
  ({ assignments: ids.map((id) => role(id)) }) as unknown as LedgerAccess;
const pulseAccess = (pulseRole: string, seesMoney: boolean) => ({
  role: pulseRole,
  seesMoney,
  seesWages: false,
  source: 'explicit',
  canLog: false,
  canManageJobs: false,
});
const ids = (panel: { sections: readonly { id: string }[] }) => panel.sections.map((s) => s.id);
const section = (panel: Awaited<ReturnType<typeof customerPanel>>, id: string) =>
  panel.sections.find((s) => s.id === id);
const facts = (panel: Awaited<ReturnType<typeof customerPanel>>, id: string) =>
  Object.fromEntries((section(panel, id)?.content?.facts ?? []).map((f) => [f.label, f.value]));

const project = (id: string, key: string, name: string, archived = false) => ({
  id,
  key,
  name,
  status: 'active',
  archived,
  url: `http://projects.test/p/${key}`,
});

beforeEach(() => {
  vi.clearAllMocks();
  state.access = { ...FULL };
  state.switches = [];
  state.member = 'member';
  state.systemReads = [];
  reads.getCustomer.mockResolvedValue({
    id: CUSTOMER,
    code: 'CUST-0007',
    name: 'Northwind',
    status: 'Active',
    contactName: 'Maya Chen',
    contactEmail: 'maya@northwind.example',
    phone: null,
    billingEmails: ['ap@northwind.example'],
    notes: 'Private note',
  });
  reads.agingReport.mockResolvedValue({
    customers: [
      {
        customerId: CUSTOMER,
        totalCents: '150000',
        pastDueCents: '50000',
        creditsCents: '0',
        inDisputeCents: '2500',
        invoices: [
          {
            id: 'inv-1',
            number: 'INV-1001',
            issueDate: '2026-11-01',
            dueDate: '2026-12-01',
            daysPastDue: 22,
            balanceCents: '50000',
          },
          {
            id: 'inv-2',
            number: 'INV-1002',
            issueDate: '2026-12-10',
            dueDate: '2027-01-09',
            daysPastDue: 0,
            balanceCents: '100000',
          },
        ],
      },
    ],
  });
  reads.getVendor.mockResolvedValue({
    id: VENDOR,
    name: 'Boxes Inc',
    kinds: ['supplier'],
    ledgerKinds: ['supplier'],
    email: 'ar@boxes.example',
    phone: null,
    notes: 'Private note',
    archivedAt: null,
  });
  reads.vendorMoney.mockResolvedValue({
    openCents: '42000',
    pastDueCents: '0',
    creditsCents: '1000',
    openBills: [
      {
        id: 'bill-1',
        number: 'BILL-0031',
        vendorRef: 'A-77',
        billDate: '2026-12-01',
        dueDate: '2026-12-31',
        status: 'approved',
        balanceCents: '42000',
        daysPastDue: -8,
      },
      {
        id: 'bill-2',
        number: 'BILL-0032',
        vendorRef: null,
        billDate: '2026-12-02',
        dueDate: null,
        status: 'credit',
        balanceCents: '1000',
        daysPastDue: null,
      },
    ],
    payments: [],
    byYear: [],
  });
  reads.resolvePulseAccess.mockResolvedValue(pulseAccess('manager', true));
  reads.getClientProfit.mockResolvedValue({
    available: true,
    moneyHidden: false,
    client: { id: 'pc-1', name: 'Northwind', targetMarginBp: 3000, path: '/clients/pc-1' },
    period: {
      from: '2026-11-23',
      to: '2026-12-23',
      revenueCents: 900000,
      costCents: 600000,
      profitCents: 300000,
      marginBp: 3333,
      unitsGood: '120',
      hours: '80',
    },
    openJobs: 2,
    atRisk: 1,
    losing: 0,
    jobs: [
      {
        id: 'job-1',
        number: 'J-1042',
        name: 'Holiday kits',
        statusLabel: 'Active',
        riskLabel: 'At risk',
        path: '/jobs/J-1042',
      },
    ],
  });
  reads.projectViewer.mockResolvedValue({ role: 'member' });
  reads.listLinkedWork.mockResolvedValue({
    projects: [project(PROJECT_A, 'NW', 'Northwind launch'), project(PROJECT_B, 'OLD', 'Old work', true)],
    tasks: [],
    openTasks: 0,
  });
});

describe('the customer panel in Ledger', () => {
  it('shows every section with a loader, and the invoice action, at full access', async () => {
    const panel = await customerPanel(ctx, ledger('ledger.bookkeeper'), CUSTOMER);
    expect(panel.subject).toEqual({
      kind: 'customer',
      name: 'Northwind',
      code: 'CUST-0007',
      status: 'Active',
    });
    expect(panel.sections.map((s) => [s.id, s.access, s.actions.map((a) => a.id)])).toEqual([
      ['core.customer.overview', 'full', []],
      ['projects.customer.projects', 'full', ['create']],
      ['ledger.customer.financials', 'full', ['invoice']],
      ['pulse.customer.profit', 'full', []],
    ]);
    expect(facts(panel, 'core.customer.overview')).toEqual({
      Code: 'CUST-0007',
      Status: 'Active',
      Contact: 'Maya Chen',
      Email: 'maya@northwind.example',
    });
    const money = section(panel, 'ledger.customer.financials')?.content;
    expect(money?.href).toBe(`/customers/${CUSTOMER}`);
    expect(facts(panel, 'ledger.customer.financials')).toEqual({
      'Owes you': '$1,500.00',
      'Past due': '$500.00',
      'In dispute': '$25.00',
      'Open invoices': '2',
    });
    expect(money?.rows).toEqual([
      { id: 'inv-1', title: 'INV-1001', detail: '$500.00 · 22 days past due', href: '/invoices/INV-1001' },
      { id: 'inv-2', title: 'INV-1002', detail: '$1,000.00 · Due Jan 9, 2027', href: '/invoices/INV-1002' },
    ]);
    expect(reads.agingReport).toHaveBeenCalledWith(ctx, null, CUSTOMER);
    const profit = section(panel, 'pulse.customer.profit')?.content;
    expect(profit?.href).toBe('http://pulse.test/clients/pc-1');
    expect(facts(panel, 'pulse.customer.profit')).toMatchObject({
      Period: 'Nov 23, 2026 to Dec 23, 2026',
      'Open jobs': '2',
      'At risk': '1',
    });
    expect(Object.keys(facts(panel, 'pulse.customer.profit'))).toEqual(
      expect.arrayContaining(['Revenue', 'Cost', 'Profit', 'Margin']),
    );
    expect(profit?.rows).toEqual([
      {
        id: 'job-1',
        title: 'Holiday kits',
        detail: 'J-1042 · Active · At risk',
        href: 'http://pulse.test/jobs/J-1042',
      },
    ]);
    // Pulse is asked for this person in this organization, by the shared customer id.
    expect(reads.getClientProfit).toHaveBeenCalledWith(
      expect.anything(),
      { orgId: ORG, userId: USER },
      { coreCustomerId: CUSTOMER },
      { jobLimit: 5 },
    );
  });

  it('never loads the CRM or the warehouse section: Ledger has no bridge read for them', async () => {
    const panel = await customerPanel(ctx, ledger('ledger.owner'), CUSTOMER);
    expect(ids(panel)).not.toContain('crm.customer.relationship');
    expect(ids(panel)).not.toContain('wms.customer.warehouse');
  });

  it('is not found for a customer the scoped read does not find, and nothing else is read', async () => {
    reads.getCustomer.mockRejectedValue(new DomainError('NOT_FOUND', 'That customer was not found.'));
    await expect(customerPanel(ctx, ledger('ledger.owner'), CUSTOMER)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(reads.agingReport).not.toHaveBeenCalled();
    expect(reads.resolvePulseAccess).not.toHaveBeenCalled();
    expect(reads.getClientProfit).not.toHaveBeenCalled();
    expect(reads.listLinkedWork).not.toHaveBeenCalled();
  });

  it('is refused when the customer read refuses the person, before any section is resolved', async () => {
    reads.getCustomer.mockRejectedValue(
      new DomainError('FORBIDDEN', "Your Ledger role doesn't include this."),
    );
    await expect(customerPanel(ctx, ledger('ledger.approver'), CUSTOMER)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(reads.agingReport).not.toHaveBeenCalled();
    expect(reads.getClientProfit).not.toHaveBeenCalled();
  });

  it('gives no Ledger money to a person without ledger.money.read, and never reads it', async () => {
    // The approver role holds neither money:read nor ap:read.
    const panel = await customerPanel(ctx, ledger('ledger.approver'), CUSTOMER);
    expect(ids(panel)).not.toContain('ledger.customer.financials');
    expect(reads.agingReport).not.toHaveBeenCalled();
    expect(JSON.stringify(panel)).not.toContain('$1,500.00');
  });

  it('gives no Ledger section to a person with no Ledger role at all', async () => {
    const panel = await customerPanel(ctx, ledger(), CUSTOMER);
    expect(ids(panel)).not.toContain('ledger.customer.financials');
    expect(reads.agingReport).not.toHaveBeenCalled();
  });

  it('shows Ledger read only with no action when Ledger is view only', async () => {
    state.access.ledger = 'read_only';
    const panel = await customerPanel(ctx, ledger('ledger.bookkeeper'), CUSTOMER);
    const money = section(panel, 'ledger.customer.financials');
    expect(money?.access).toBe('read_only');
    expect(money?.actions).toEqual([]);
    expect(money?.content?.facts.length).toBeGreaterThan(0);
  });

  describe('the Pulse section', () => {
    it('shows read only with no action when Pulse is view only', async () => {
      state.access.pulse = 'read_only';
      const panel = await customerPanel(ctx, ledger('ledger.bookkeeper'), CUSTOMER);
      expect(section(panel, 'pulse.customer.profit')).toMatchObject({ access: 'read_only', actions: [] });
    });

    it('is absent when Pulse is locked, and the Pulse bridge is never asked', async () => {
      state.access.pulse = 'locked';
      const panel = await customerPanel(ctx, ledger('ledger.owner'), CUSTOMER);
      expect(ids(panel)).not.toContain('pulse.customer.profit');
      expect(reads.resolvePulseAccess).not.toHaveBeenCalled();
      expect(reads.getClientProfit).not.toHaveBeenCalled();
      expect(state.systemReads.filter((reason) => reason.includes('Pulse'))).toEqual([]);
    });

    it('is absent when Pulse is switched off for the organization, and its profit is never read', async () => {
      state.switches = [{ capability: 'pulse.app', enabled: false }];
      const panel = await customerPanel(ctx, ledger('ledger.owner'), CUSTOMER);
      expect(ids(panel)).not.toContain('pulse.customer.profit');
      expect(reads.getClientProfit).not.toHaveBeenCalled();
      // The other sections still show.
      expect(ids(panel)).toContain('ledger.customer.financials');
    });

    it('is absent when the person holds no Pulse role', async () => {
      reads.resolvePulseAccess.mockResolvedValue(pulseAccess('none', false));
      const panel = await customerPanel(ctx, ledger('ledger.owner'), CUSTOMER);
      expect(ids(panel)).not.toContain('pulse.customer.profit');
      expect(reads.getClientProfit).not.toHaveBeenCalled();
    });

    it('is absent when the person lost their last Pulse grant', async () => {
      reads.resolvePulseAccess.mockResolvedValue({ ...pulseAccess('manager', true), canRead: false });
      const panel = await customerPanel(ctx, ledger('ledger.owner'), CUSTOMER);
      expect(ids(panel)).not.toContain('pulse.customer.profit');
      expect(reads.getClientProfit).not.toHaveBeenCalled();
    });

    it('is absent when the Pulse role does not hold pulse.money.read', async () => {
      // A supervisor reads Pulse but sees no money without the per person switch.
      reads.resolvePulseAccess.mockResolvedValue(pulseAccess('supervisor', false));
      const panel = await customerPanel(ctx, ledger('ledger.owner'), CUSTOMER);
      expect(ids(panel)).not.toContain('pulse.customer.profit');
      expect(reads.getClientProfit).not.toHaveBeenCalled();
    });

    it('shows for a supervisor with the sees money switch', async () => {
      reads.resolvePulseAccess.mockResolvedValue(pulseAccess('supervisor', true));
      const panel = await customerPanel(ctx, ledger('ledger.owner'), CUSTOMER);
      expect(ids(panel)).toContain('pulse.customer.profit');
    });

    it('shows for a custom Pulse role, which has no built in name', async () => {
      reads.resolvePulseAccess.mockResolvedValue({ ...pulseAccess('none', true), canRead: true });
      const panel = await customerPanel(ctx, ledger('ledger.owner'), CUSTOMER);
      expect(ids(panel)).toContain('pulse.customer.profit');
    });

    it('is absent when the bridge hides money from the person, whatever the resolver said', async () => {
      reads.getClientProfit.mockResolvedValue({
        available: true,
        moneyHidden: true,
        client: { id: 'pc-1', name: 'Northwind', targetMarginBp: null, path: '/clients/pc-1' },
        period: { from: '2026-11-23', to: '2026-12-23', revenueCents: null, costCents: null },
        openJobs: 2,
        atRisk: 0,
        losing: 0,
        jobs: [],
      });
      const panel = await customerPanel(ctx, ledger('ledger.owner'), CUSTOMER);
      expect(ids(panel)).not.toContain('pulse.customer.profit');
    });

    it.each([
      ['Pulse is not installed', { available: false, reason: 'not_installed' }],
      ['the bridge refuses the person', { available: false, reason: 'no_access' }],
      ['Pulse has no client for the customer', { available: true, moneyHidden: false, client: null }],
    ])('is absent when %s', async (_name, answer) => {
      reads.getClientProfit.mockResolvedValue(answer);
      const panel = await customerPanel(ctx, ledger('ledger.owner'), CUSTOMER);
      expect(ids(panel)).not.toContain('pulse.customer.profit');
    });

    it('leaves out a money field the bridge did not fill in', async () => {
      const full = await reads.getClientProfit();
      reads.getClientProfit.mockResolvedValue({
        ...full,
        period: { ...full.period, costCents: null, profitCents: null, marginBp: null },
      });
      const panel = await customerPanel(ctx, ledger('ledger.owner'), CUSTOMER);
      const shown = Object.keys(facts(panel, 'pulse.customer.profit'));
      expect(shown).toContain('Revenue');
      expect(shown).not.toContain('Cost');
      expect(shown).not.toContain('Profit');
      expect(shown).not.toContain('Margin');
    });

    it('stays with no content when its read fails, and the other sections still show', async () => {
      reads.getClientProfit.mockRejectedValue(new Error('connection lost'));
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const panel = await customerPanel(ctx, ledger('ledger.bookkeeper'), CUSTOMER);
      expect(section(panel, 'pulse.customer.profit')).toMatchObject({ content: null, actions: [] });
      expect(section(panel, 'ledger.customer.financials')?.content).not.toBeNull();
    });
  });

  it('keeps the Ledger section with no content when its read fails', async () => {
    reads.agingReport.mockRejectedValue(new Error('connection lost'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const panel = await customerPanel(ctx, ledger('ledger.bookkeeper'), CUSTOMER);
    expect(section(panel, 'ledger.customer.financials')).toMatchObject({ content: null, actions: [] });
    expect(section(panel, 'core.customer.overview')?.content).not.toBeNull();
  });

  it('shows zero money and no rows for a customer with nothing open', async () => {
    reads.agingReport.mockResolvedValue({ customers: [] });
    const panel = await customerPanel(ctx, ledger('ledger.viewer'), CUSTOMER);
    expect(facts(panel, 'ledger.customer.financials')).toEqual({
      'Owes you': '$0.00',
      'Past due': '$0.00',
      'Open invoices': '0',
    });
    expect(section(panel, 'ledger.customer.financials')?.content?.rows).toEqual([]);
    // A viewer writes no invoice.
    expect(section(panel, 'ledger.customer.financials')?.actions).toEqual([]);
  });

  describe('the Projects section', () => {
    it('lists the projects the bridge shows this person, never an archived one', async () => {
      const panel = await customerPanel(ctx, ledger('ledger.owner'), CUSTOMER);
      expect(section(panel, 'projects.customer.projects')?.content).toEqual({
        facts: [{ label: 'Projects', value: '1' }],
        rows: [
          {
            id: PROJECT_A,
            title: 'Northwind launch',
            detail: 'NW · Active',
            href: 'http://projects.test/p/NW',
          },
        ],
      });
      expect(reads.listLinkedWork).toHaveBeenCalledWith(
        expect.anything(),
        { orgId: ORG, userId: USER },
        [{ type: 'core_customer', id: CUSTOMER }],
        { projectsUrl: 'http://projects.test' },
      );
    });

    it('reads the person’s Core rows for Projects when Projects keeps its roles there', async () => {
      reads.projectViewer.mockResolvedValue({
        role: 'guest',
        grants: [
          {
            app: 'projects',
            role: 'projects.project_viewer',
            permissions: ['projects.projects.read'],
            scopes: { project: [PROJECT_A] },
          },
        ],
      });
      const panel = await customerPanel(ctx, ledger('ledger.owner'), CUSTOMER);
      expect(section(panel, 'projects.customer.projects')?.content?.rows?.map((r) => r.id)).toEqual([
        PROJECT_A,
      ]);
      // A project viewer makes no project.
      expect(section(panel, 'projects.customer.projects')?.actions).toEqual([]);
    });

    it('is absent when the person has no access to Projects', async () => {
      reads.projectViewer.mockResolvedValue(null);
      const panel = await customerPanel(ctx, ledger('ledger.owner'), CUSTOMER);
      expect(ids(panel)).not.toContain('projects.customer.projects');
      expect(reads.listLinkedWork).not.toHaveBeenCalled();
    });

    it('is absent when the bridge shows the person no project for the customer', async () => {
      reads.listLinkedWork.mockResolvedValue({ projects: [], tasks: [], openTasks: 0 });
      const panel = await customerPanel(ctx, ledger('ledger.owner'), CUSTOMER);
      expect(ids(panel)).not.toContain('projects.customer.projects');
    });

    it('is absent when Projects is locked, and the Projects bridge is never asked', async () => {
      state.access.projects = 'locked';
      const panel = await customerPanel(ctx, ledger('ledger.owner'), CUSTOMER);
      expect(ids(panel)).not.toContain('projects.customer.projects');
      expect(reads.projectViewer).not.toHaveBeenCalled();
      expect(reads.listLinkedWork).not.toHaveBeenCalled();
    });

    it('shows read only with no action when Projects is view only', async () => {
      state.access.projects = 'read_only';
      const panel = await customerPanel(ctx, ledger('ledger.owner'), CUSTOMER);
      expect(section(panel, 'projects.customer.projects')).toMatchObject({
        access: 'read_only',
        actions: [],
      });
    });

    it('is absent when the Projects read fails, and the rest of the panel still shows', async () => {
      reads.listLinkedWork.mockRejectedValue(new Error('connection lost'));
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const panel = await customerPanel(ctx, ledger('ledger.owner'), CUSTOMER);
      expect(ids(panel)).not.toContain('projects.customer.projects');
      expect(ids(panel)).toContain('ledger.customer.financials');
    });
  });

  it('gives a suspended member no Core section', async () => {
    state.member = 'deactivated:member';
    const panel = await customerPanel(ctx, ledger('ledger.owner'), CUSTOMER);
    expect(ids(panel)).not.toContain('core.customer.overview');
  });

  it('never returns a field of the customer the panel does not show', async () => {
    const panel = await customerPanel(ctx, ledger('ledger.owner'), CUSTOMER);
    expect(JSON.stringify(panel)).not.toContain('Private note');
    expect(JSON.stringify(panel)).not.toContain('ap@northwind.example');
  });
});

describe('the rows of the Projects section', () => {
  const rows = [
    { id: PROJECT_A, key: 'NW', name: 'Northwind launch', status: 'active' as const, url: '/a' },
    { id: PROJECT_B, key: 'OPS', name: 'Operations', status: 'on_hold' as const, url: '/b' },
  ];

  it('keeps only the rows the resolver allows', () => {
    const content = projectsSection(rows, (place) => place.project === PROJECT_B);
    expect(content?.facts).toEqual([{ label: 'Projects', value: '1' }]);
    expect(content?.rows).toEqual([
      { id: PROJECT_B, title: 'Operations', detail: 'OPS · On hold', href: '/b' },
    ]);
  });

  it('is nothing when the resolver allows no row', () => {
    expect(projectsSection(rows, () => false)).toBeNull();
  });
});

describe('the vendor panel in Ledger', () => {
  it('shows the vendor with what is owed and the bill action at full access', async () => {
    const panel = await vendorPanel(ctx, ledger('ledger.bookkeeper'), VENDOR);
    expect(panel.subject).toEqual({ kind: 'vendor', name: 'Boxes Inc', status: 'Active' });
    expect(panel.sections.map((s) => [s.id, s.access, s.actions.map((a) => a.id)])).toEqual([
      ['core.vendor.overview', 'full', []],
      ['ledger.vendor.payables', 'full', ['bill']],
    ]);
    expect(panel.sections[0]?.content?.facts).toEqual([
      { label: 'Name', value: 'Boxes Inc' },
      { label: 'Status', value: 'Active' },
      { label: 'Kind', value: 'Supplier' },
      { label: 'Email', value: 'ar@boxes.example' },
    ]);
    expect(panel.sections[1]?.content).toEqual({
      href: `/vendors/${VENDOR}`,
      facts: [
        { label: 'You owe', value: '$420.00' },
        { label: 'Past due', value: '$0.00' },
        { label: 'Credits to use', value: '$10.00' },
        { label: 'Open bills', value: '1' },
      ],
      rows: [
        { id: 'bill-1', title: 'BILL-0031', detail: '$420.00 · Due Dec 31, 2026', href: '/bills/BILL-0031' },
        { id: 'bill-2', title: 'BILL-0032', detail: '$10.00 · Credit', href: '/bills/BILL-0032' },
      ],
    });
    expect(reads.vendorMoney).toHaveBeenCalledWith(ctx, VENDOR);
  });

  it('never loads the warehouse section: Ledger has no bridge read for it', async () => {
    const panel = await vendorPanel(ctx, ledger('ledger.owner'), VENDOR);
    expect(ids(panel)).not.toContain('wms.vendor.purchasing');
  });

  it('asks no sibling bridge', async () => {
    await vendorPanel(ctx, ledger('ledger.owner'), VENDOR);
    // Only the person's own organization roles are read outside the Ledger role.
    expect(state.systemReads).toEqual([
      expect.stringMatching(/^the organization roles of the signed in person/),
    ]);
    expect(reads.resolvePulseAccess).not.toHaveBeenCalled();
    expect(reads.projectViewer).not.toHaveBeenCalled();
  });

  it('is not found for a vendor the scoped read does not find, and nothing else is read', async () => {
    reads.getVendor.mockRejectedValue(new DomainError('NOT_FOUND', 'That vendor was not found.'));
    await expect(vendorPanel(ctx, ledger('ledger.owner'), VENDOR)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(reads.vendorMoney).not.toHaveBeenCalled();
  });

  it('gives no payables to a person without ledger.payables.read, and never reads them', async () => {
    const panel = await vendorPanel(ctx, ledger('ledger.approver'), VENDOR);
    expect(ids(panel)).toEqual(['core.vendor.overview']);
    expect(reads.vendorMoney).not.toHaveBeenCalled();
    expect(JSON.stringify(panel)).not.toContain('$420.00');
  });

  it('shows payables read only with no action when Ledger is view only', async () => {
    state.access.ledger = 'read_only';
    const panel = await vendorPanel(ctx, ledger('ledger.bookkeeper'), VENDOR);
    expect(panel.sections[1]).toMatchObject({
      id: 'ledger.vendor.payables',
      access: 'read_only',
      actions: [],
    });
  });

  it('offers no bill action to a person who cannot enter bills', async () => {
    const panel = await vendorPanel(ctx, ledger('ledger.viewer'), VENDOR);
    expect(panel.sections[1]).toMatchObject({ id: 'ledger.vendor.payables', actions: [] });
  });

  it('leaves the payables section out when the money read answers nothing', async () => {
    reads.vendorMoney.mockResolvedValue(null);
    const panel = await vendorPanel(ctx, ledger('ledger.owner'), VENDOR);
    expect(ids(panel)).toEqual(['core.vendor.overview']);
  });

  it('keeps the payables section with no content when its read fails', async () => {
    reads.vendorMoney.mockRejectedValue(new Error('connection lost'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const panel = await vendorPanel(ctx, ledger('ledger.owner'), VENDOR);
    expect(panel.sections[1]).toMatchObject({ id: 'ledger.vendor.payables', content: null, actions: [] });
    expect(panel.sections[0]?.content).not.toBeNull();
  });

  it('reads an archived vendor as archived and never returns its notes', async () => {
    reads.getVendor.mockResolvedValue({
      ...(await reads.getVendor()),
      archivedAt: new Date('2026-06-01T00:00:00Z'),
    });
    const panel = await vendorPanel(ctx, ledger('ledger.owner'), VENDOR);
    expect(panel.subject.status).toBe('Archived');
    expect(JSON.stringify(panel)).not.toContain('Private note');
  });
});
