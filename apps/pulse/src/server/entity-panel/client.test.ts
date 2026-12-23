/**
 * The client panel in Pulse (UX-09, T-25): which sections one person gets, and that a section they do not get
 * is never read. Pulse's record reads, the database and the sibling bridges are stand ins; the plan, switches
 * and roles go through the real viewer and the real resolver.
 */
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { templateAssignment } from '@kitstak/db/member-roles';
import type { DomainContext } from '@/server/domain/_shared';
import { DomainError } from '@/server/errors';

const ORG = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const CLIENT = '33333333-3333-4333-8333-333333333333';
const CUSTOMER = '44444444-4444-4444-8444-444444444444';
const PROJECT_A = '55555555-5555-4555-8555-555555555555';
const PROJECT_B = '66666666-6666-4666-8666-666666666666';

type Level = 'full' | 'read_only' | 'locked';

const state = vi.hoisted(() => ({
  access: {} as Record<string, 'full' | 'read_only' | 'locked' | 'broken'>,
  switches: [] as { capability: string; enabled: boolean }[],
  member: 'member' as string | null,
}));
const reads = vi.hoisted(() => ({
  requireMoney: vi.fn(),
  pulseAccessFor: vi.fn(),
  getClient: vi.fn(),
  listSites: vi.fn(),
  getSettings: vi.fn(),
  getProfit: vi.fn(),
  resolveLedgerAccess: vi.fn(),
  getCustomerBalance: vi.fn(),
  listOpenInvoices: vi.fn(),
  projectViewer: vi.fn(),
  listLinkedWork: vi.fn(),
}));

vi.mock('@/server/domain/access', () => ({
  requireMoney: reads.requireMoney,
  pulseAccessFor: reads.pulseAccessFor,
}));
vi.mock('@/server/domain/catalog', () => ({ getClient: reads.getClient, listSites: reads.listSites }));
vi.mock('@/server/domain/settings', () => ({ getSettings: reads.getSettings }));
vi.mock('@/server/domain/profit', () => ({ getProfit: reads.getProfit }));
vi.mock('@/server/entitlements', async () => {
  const { siblingLevel } = await import('@kitstak/entitlements/sibling');
  return {
    orgPulseAccess: async () => state.access.pulse ?? 'locked',
    orgSiblingLevel: async (_org: string, app: string, use: 'read' | 'write') => {
      const level = state.access[app] ?? 'locked';
      if (level === 'broken') throw new Error('entitlements away');
      return siblingLevel(level, use);
    },
  };
});
vi.mock('@/server/integrations/detect', () => {
  const dialect = new PgDialect();
  return {
    siblingDb: {
      execute: async (query: SQL) => {
        const { sql: text, params } = dialect.sqlToQuery(query);
        if (!params.includes('11111111-1111-4111-8111-111111111111')) throw new Error('not scoped');
        if (text.includes('core.capability_settings')) return { rows: state.switches };
        if (text.includes('core.member')) return { rows: state.member ? [{ role: state.member }] : [] };
        throw new Error('unexpected statement: ' + text);
      },
    },
  };
});
vi.mock('@/server/db', () => ({ db: {} }));
vi.mock('@/server/db/scope', () => ({ scoped: <F>(fn: F) => fn }));
vi.mock('@/server/env', () => ({
  appUrls: () => ({ ledger: 'http://ledger.test', projects: 'http://projects.test' }),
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
  listLinkedWork: reads.listLinkedWork,
}));

const { clientPanel } = await import('./client');
const { projectsSection } = await import('./sibling-reads');

const ctx: DomainContext = {
  orgId: ORG,
  orgSlug: 'acme',
  userId: USER,
  userName: 'Pat',
  orgRole: 'member',
  actorKind: 'user',
};
const FULL: Record<string, Level> = {
  crm: 'full',
  wms: 'full',
  projects: 'full',
  pulse: 'full',
  crew: 'full',
  ledger: 'full',
};
const pulseAs = (role: string, seesMoneySwitch = false) => ({
  role,
  seesMoneySwitch,
  seesMoney: true,
  seesWages: false,
  source: 'explicit',
});
const ledgerAs = (...roles: string[]) => ({
  assignments: roles.map((role) => templateAssignment('ledger', role)!),
});
type Panel = Awaited<ReturnType<typeof clientPanel>>;
const open = () => clientPanel(ctx, CLIENT);
const ids = (panel: Panel) => panel.sections.map((s) => s.id);
const section = (panel: Panel, id: string) => panel.sections.find((s) => s.id === id);
const facts = (panel: Panel, id: string) =>
  Object.fromEntries((section(panel, id)?.content?.facts ?? []).map((f) => [f.label, f.value]));
const job = (key: string, number: string, name: string, revenueCents: number, profitCents: number) => ({
  key,
  label: number,
  sublabel: name,
  revenueCents,
  profitCents,
  riskStatus: 'at_risk',
});
const project = (id: string, key: string, name: string, archived = false) => ({
  id,
  key,
  name,
  status: 'active',
  archived,
  url: `http://projects.test/p/${key}`,
});
const client = {
  id: CLIENT,
  code: 'NW',
  name: 'Northwind',
  status: 'active',
  contactName: 'Maya Chen',
  contactEmail: 'maya@northwind.example',
  phone: null,
  notes: 'Private note',
  coreCustomerId: CUSTOMER as string | null,
  openJobCount: 2,
  deletedAt: null as string | null,
};

beforeEach(() => {
  vi.clearAllMocks();
  state.access = { ...FULL };
  state.switches = [];
  state.member = 'member';
  reads.requireMoney.mockResolvedValue({});
  reads.pulseAccessFor.mockResolvedValue(pulseAs('manager'));
  reads.getClient.mockResolvedValue(client);
  reads.listSites.mockResolvedValue([{ isDefault: true, today: '2026-12-23' }]);
  reads.getSettings.mockResolvedValue({ timezone: 'UTC', weekStart: 1 });
  reads.getProfit.mockResolvedValue({
    moneyHidden: false,
    total: { revenueCents: 900000, costCents: 600000, profitCents: 300000, marginBp: 3333 },
    rows: [
      job('job-1', 'J-1', 'Small run', 100000, 10000),
      { ...job('none', 'No job', 'No job', 500000, 0), sublabel: null },
      job('job-2', 'J-2', 'Holiday kits', 300000, 290000),
    ],
  });
  reads.resolveLedgerAccess.mockResolvedValue(ledgerAs('ledger.bookkeeper'));
  reads.getCustomerBalance.mockResolvedValue({
    available: true,
    moneyHidden: false,
    coreCustomerId: CUSTOMER,
    balanceCents: '150000',
    pastDueCents: '50000',
    inDisputeCents: '0',
    openCount: 1,
    oldestOpen: null,
    promise: null,
  });
  reads.listOpenInvoices.mockResolvedValue({
    available: true,
    moneyHidden: false,
    invoices: [
      { id: 'inv-1', number: 'INV-1001', dueDate: '2026-12-01', balanceCents: '50000', daysPastDue: 22 },
      { id: 'inv-2', number: 'INV-1002', dueDate: '2027-01-09', balanceCents: '100000', daysPastDue: 0 },
    ],
  });
  reads.projectViewer.mockResolvedValue({ role: 'member' });
  reads.listLinkedWork.mockResolvedValue({
    projects: [project(PROJECT_A, 'NW', 'Northwind launch'), project(PROJECT_B, 'OLD', 'Old work', true)],
  });
});

describe('the client panel in Pulse', () => {
  it('shows every section with a loader, and the invoice action, at full access', async () => {
    const panel = await open();
    expect(panel.subject).toEqual({ kind: 'customer', name: 'Northwind', code: 'NW', status: 'Active' });
    expect(panel.sections.map((s) => [s.id, s.access, s.actions.map((a) => a.id)])).toEqual([
      ['core.customer.overview', 'full', []],
      ['projects.customer.projects', 'full', ['create']],
      ['ledger.customer.financials', 'full', ['invoice']],
      ['pulse.customer.profit', 'full', []],
    ]);
    expect(facts(panel, 'core.customer.overview')).toEqual({
      Code: 'NW',
      Status: 'Active',
      Contact: 'Maya Chen',
      Email: 'maya@northwind.example',
    });
  });

  it('reads profit for this client in the period its page opens with, biggest jobs first', async () => {
    const panel = await open();
    expect(reads.getProfit).toHaveBeenCalledWith(ctx, 'job', {
      from: '2026-09-25',
      to: '2026-12-23',
      clientId: CLIENT,
    });
    expect(facts(panel, 'pulse.customer.profit')).toEqual({
      Period: 'Sep 25 to Dec 23, 2026',
      Revenue: '$9,000.00',
      Cost: '$6,000.00',
      Profit: '$3,000.00',
      'Job margin': '33.3%',
      'Open jobs': '2',
    });
    const content = section(panel, 'pulse.customer.profit')?.content;
    expect(content?.href).toBe(`/clients/${CLIENT}`);
    expect(content?.rows).toEqual([
      { id: 'job-2', title: 'Holiday kits', detail: 'J-2 · $2,900.00 profit · At risk', href: '/jobs/J-2' },
      { id: 'job-1', title: 'Small run', detail: 'J-1 · $100.00 profit · At risk', href: '/jobs/J-1' },
    ]);
  });

  it('asks Ledger for this person in this organization and links to Ledger', async () => {
    const panel = await open();
    const who = { orgId: ORG, userId: USER };
    expect(reads.resolveLedgerAccess).toHaveBeenCalledWith(expect.anything(), who);
    expect(reads.getCustomerBalance).toHaveBeenCalledWith(expect.anything(), who, {
      coreCustomerId: CUSTOMER,
    });
    expect(section(panel, 'ledger.customer.financials')?.content).toEqual({
      href: `http://ledger.test/customers/by-link?coreCustomerId=${CUSTOMER}`,
      facts: [
        { label: 'Balance', value: '$1,500.00' },
        { label: 'Past due', value: '$500.00' },
        { label: 'Open invoices', value: '1' },
      ],
      rows: [
        {
          id: 'inv-1',
          title: 'INV-1001',
          detail: '$500.00 · 22 days past due',
          href: 'http://ledger.test/invoices/INV-1001',
        },
        {
          id: 'inv-2',
          title: 'INV-1002',
          detail: '$1,000.00 · Due Jan 9, 2027',
          href: 'http://ledger.test/invoices/INV-1002',
        },
      ],
    });
  });

  it('is refused for a person who sees no money, before anything is read', async () => {
    reads.requireMoney.mockRejectedValue(new DomainError('FORBIDDEN', 'No money.'));
    await expect(open()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    for (const read of [reads.getClient, reads.getProfit, reads.resolveLedgerAccess, reads.projectViewer])
      expect(read).not.toHaveBeenCalled();
  });

  it('is not found for a client the scoped read does not find, and nothing else is read', async () => {
    reads.getClient.mockRejectedValue(new DomainError('NOT_FOUND', 'That client was not found.'));
    await expect(open()).rejects.toMatchObject({ code: 'NOT_FOUND' });
    for (const read of [reads.getProfit, reads.resolveLedgerAccess, reads.projectViewer])
      expect(read).not.toHaveBeenCalled();
  });

  it('never loads the CRM or the warehouse section: Pulse has no bridge read for them', async () => {
    const panel = await open();
    expect(ids(panel)).not.toContain('crm.customer.relationship');
    expect(ids(panel)).not.toContain('wms.customer.warehouse');
  });

  it('asks no sibling for a client with no shared customer', async () => {
    reads.getClient.mockResolvedValue({ ...client, coreCustomerId: null });
    expect(ids(await open())).toEqual(['core.customer.overview', 'pulse.customer.profit']);
    for (const read of [reads.resolveLedgerAccess, reads.getCustomerBalance, reads.projectViewer])
      expect(read).not.toHaveBeenCalled();
  });

  it('gives a suspended member no Core section', async () => {
    state.member = 'admin,deactivated:member';
    expect(ids(await open())).not.toContain('core.customer.overview');
  });

  it('never returns the notes of the client', async () => {
    expect(JSON.stringify(await open())).not.toContain('Private note');
  });

  it('says a deleted client is deleted', async () => {
    reads.getClient.mockResolvedValue({ ...client, deletedAt: '2026-06-01T00:00:00.000Z' });
    expect((await open()).subject.status).toBe('Deleted');
  });

  it('leaves profit out when Pulse hides money, whatever the resolver said', async () => {
    reads.getProfit.mockResolvedValue({ moneyHidden: true, total: {}, rows: [] });
    expect(ids(await open())).not.toContain('pulse.customer.profit');
  });

  it('never reads profit for a person whose Pulse role does not hold pulse.money.read', async () => {
    reads.pulseAccessFor.mockResolvedValue(pulseAs('supervisor'));
    expect(ids(await open())).not.toContain('pulse.customer.profit');
    expect(reads.getProfit).not.toHaveBeenCalled();
  });

  it('reads the Core rows for Pulse when Pulse keeps its roles there', async () => {
    reads.pulseAccessFor.mockResolvedValue({ ...pulseAs('manager'), assignments: [] });
    expect(ids(await open())).not.toContain('pulse.customer.profit');
  });

  it('keeps a section with no content when its read fails, and the others still show', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    reads.getProfit.mockRejectedValue(new Error('connection lost'));
    const panel = await open();
    expect(section(panel, 'pulse.customer.profit')).toMatchObject({ content: null, actions: [] });
    expect(section(panel, 'ledger.customer.financials')?.content).not.toBeNull();
  });

  describe('the Ledger section', () => {
    it('is absent for a person with no Ledger role, and the balance is never read', async () => {
      reads.resolveLedgerAccess.mockResolvedValue(ledgerAs());
      expect(ids(await open())).not.toContain('ledger.customer.financials');
      expect(reads.getCustomerBalance).not.toHaveBeenCalled();
    });

    it('is absent for a Ledger role that reads no money, and the balance is never read', async () => {
      reads.resolveLedgerAccess.mockResolvedValue(ledgerAs('ledger.approver'));
      expect(ids(await open())).not.toContain('ledger.customer.financials');
      expect(reads.getCustomerBalance).not.toHaveBeenCalled();
    });

    it('offers no invoice action to a person who cannot write invoices', async () => {
      reads.resolveLedgerAccess.mockResolvedValue(ledgerAs('ledger.viewer'));
      expect(section(await open(), 'ledger.customer.financials')).toMatchObject({ actions: [] });
    });

    it('is absent when Ledger is locked, and the Ledger bridge is never asked', async () => {
      state.access.ledger = 'locked';
      expect(ids(await open())).not.toContain('ledger.customer.financials');
      expect(reads.resolveLedgerAccess).not.toHaveBeenCalled();
    });

    it('is absent when the plan of Ledger cannot be read', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      state.access.ledger = 'broken';
      const panel = await open();
      expect(ids(panel)).not.toContain('ledger.customer.financials');
      expect(ids(panel)).toContain('pulse.customer.profit');
    });

    it('is absent when Ledger is switched off for the organization', async () => {
      state.switches = [{ capability: 'ledger.app', enabled: false }];
      expect(ids(await open())).not.toContain('ledger.customer.financials');
      expect(reads.getCustomerBalance).not.toHaveBeenCalled();
    });

    it('shows read only with no action when Ledger is view only', async () => {
      state.access.ledger = 'read_only';
      expect(section(await open(), 'ledger.customer.financials')).toMatchObject({
        access: 'read_only',
        actions: [],
      });
    });

    it.each([
      ['Ledger hides money', { available: true, moneyHidden: true, openCount: 3 }],
      ['Ledger is not installed', { available: false, reason: 'not_installed' }],
      ['Ledger does not know the customer', { available: false, reason: 'not_linked' }],
    ])('is absent when %s', async (_name, answer) => {
      reads.getCustomerBalance.mockResolvedValue(answer);
      expect(ids(await open())).not.toContain('ledger.customer.financials');
    });

    it('says it could not be read when the bridge failed', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      reads.getCustomerBalance.mockResolvedValue({ available: false, reason: 'error' });
      expect(section(await open(), 'ledger.customer.financials')).toMatchObject({ content: null });
    });
  });

  describe('the Projects section', () => {
    it('lists the projects the bridge shows this person, never an archived one', async () => {
      expect(section(await open(), 'projects.customer.projects')?.content).toEqual({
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

    it('is absent when the person has no access to Projects', async () => {
      reads.projectViewer.mockResolvedValue(null);
      expect(ids(await open())).not.toContain('projects.customer.projects');
      expect(reads.listLinkedWork).not.toHaveBeenCalled();
    });

    it('is absent when Projects is locked, and the Projects bridge is never asked', async () => {
      state.access.projects = 'locked';
      expect(ids(await open())).not.toContain('projects.customer.projects');
      expect(reads.projectViewer).not.toHaveBeenCalled();
    });

    it('is absent when the Projects read fails, and the rest of the panel still shows', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      reads.listLinkedWork.mockRejectedValue(new Error('connection lost'));
      const panel = await open();
      expect(ids(panel)).not.toContain('projects.customer.projects');
      expect(ids(panel)).toContain('pulse.customer.profit');
    });

    it('keeps only the rows the resolver allows', () => {
      const rows = [
        { id: PROJECT_A, key: 'NW', name: 'Northwind launch', status: 'active' as const, url: '/a' },
        { id: PROJECT_B, key: 'OPS', name: 'Operations', status: 'on_hold' as const, url: '/b' },
      ];
      expect(projectsSection(rows, (place) => place.project === PROJECT_B)?.rows).toEqual([
        { id: PROJECT_B, title: 'Operations', detail: 'OPS · On hold', href: '/b' },
      ]);
      expect(projectsSection(rows, () => false)).toBeNull();
    });
  });
});
