/**
 * The sibling rule in Ledger (docs/architecture/CAPABILITY_REGISTRY.md CR-4, F-127): what Ledger
 * reads from a sibling shows when the sibling is view only and hides only when it is locked; what
 * writes into or through a sibling (invoices drafted from it, tasks made in it, the Pulse month lock,
 * a new purchase order match, Add from CRM, change notes) needs the sibling at full access.
 *
 * The database and the bridges are stand ins: these tests check the gate in front of each read and
 * write, for a full, a view only and a locked sibling. The close with a real view only Pulse is in
 * `close.db.test.ts`, Add from CRM with a real view only CRM in `crm-accounts.db.test.ts`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import type { DomainContext } from './_shared';

type Access = 'full' | 'read_only' | 'locked';
type App = 'crm' | 'wms' | 'projects' | 'pulse' | 'crew' | 'ledger';

const mocks = vi.hoisted(() => ({
  approval: vi.fn<(...args: unknown[]) => Promise<string | null>>().mockResolvedValue('2026-12-17'),
  access: {} as Record<string, 'full' | 'read_only' | 'locked'>,
  execute: null as unknown as ReturnType<typeof vi.fn>,
  emit: null as unknown as ReturnType<typeof vi.fn>,
}));

vi.mock('@/server/entitlements', async () => {
  const { siblingLevel } = await import('@kitstak/entitlements/sibling');
  const access = (app: string) => mocks.access[app] ?? 'locked';
  return {
    orgSiblingLevel: async (_org: string, app: string, use: 'read' | 'write' | 'closes_fallback') =>
      siblingLevel(access(app), use),
    orgModuleFlags: async () => ({
      crm: access('crm') === 'full',
      wms: access('wms') === 'full',
      projects: access('projects') === 'full',
      pulse: access('pulse') === 'full',
      crew: access('crew') === 'full',
      ledger: true,
    }),
  };
});
vi.mock('@/server/db', () => {
  mocks.execute = vi.fn(async () => ({ rows: [{ ok: true, cost: null }] }));
  return { db: { execute: mocks.execute } };
});
vi.mock('@/server/db/scope', () => ({
  scoped: <F>(fn: F) => fn,
  asSystem: (_reason: string, run: () => unknown) => run(),
}));
vi.mock('@/server/env', () => ({
  appUrls: () => ({ projects: 'http://projects.test', pulse: 'http://pulse.test' }),
}));
vi.mock('@kitstak/db/wms-tenants', () => ({
  findWmsTenantSchema: async () => 'wms_test',
  isWmsSchemaName: () => true,
  wmsTable: () => sql`wms_test.t`,
}));
vi.mock('@kitstak/pulse-bridge', () => {
  mocks.emit = vi.fn(async () => ({ queued: true }));
  return {
    emitBridgeEvent: mocks.emit,
    getCloseReadiness: async () => ({
      status: 'open',
      closedVia: null,
      entriesNeedingRate: 0,
      daysWithUnitsNoHours: 0,
      changesWaiting: 0,
    }),
    getEarnedBilled: async () => [{ jobId: 'j1' }],
    getReadyToBill: async () => [{ jobId: 'j1' }],
    getRepeatingCostMonths: async () => [
      { month: '2026-11', category: 'rent', rows: 1, amountCents: '150000' },
    ],
    lockMonthForLedger: vi.fn(),
    reopenMonthForLedger: vi.fn(),
  };
});
vi.mock('@kitstak/pm-bridge', () => ({
  projectViewer: async () => ({ role: 'member' }),
  visibleProjects: () => sql`true`,
  pmAvailability: async () => ({ installed: true }),
  listWritableProjects: async () => [{ id: 'p1', key: 'OPS', name: 'Ops' }],
  listOrgPeople: async () => [],
  createTaskFromExternal: vi.fn(),
  isBridgeError: () => false,
}));
vi.mock('@kitstak/crew-bridge', () => ({
  crewAvailability: async () => ({ installed: true }),
  lastAgencyApprovalDay: mocks.approval,
  getAgencyHours: async () => ({ available: true, rows: [] }),
}));

const pulse = await import('./pulse-jobs');
const projects = await import('./projects-tasks');
const wmsBills = await import('./wms-bills');
const wmsPos = await import('./wms-purchase-orders');
const crew = await import('./crew-hours');
const crm = await import('./crm-accounts');
const { siblingFacts } = await import('./close-checks');
const { connectedApps } = await import('./connected-apps');

const tx = { execute: mocks.execute } as unknown as import('@/server/db').Transaction;
const ctx = {
  orgId: '11111111-1111-4111-8111-111111111111',
  userId: '22222222-2222-4222-8222-222222222222',
  actorKind: 'user',
} as DomainContext;
const PO_LINE = '33333333-3333-4333-8333-333333333333';
const TASK = '44444444-4444-4444-8444-444444444444';

function all(access: Access): void {
  for (const app of ['crm', 'wms', 'projects', 'pulse', 'crew'] as const) mocks.access[app] = access;
}

beforeEach(() => {
  mocks.access = { ledger: 'full' } as Record<App, Access>;
  mocks.execute.mockClear();
  mocks.approval.mockClear();
  mocks.emit.mockClear();
});

describe('Pulse', () => {
  it('view only: what is tagged and earned still shows; billing, the month lock and change notes wait', async () => {
    mocks.access.pulse = 'read_only';
    expect(await pulse.pulseJobsAvailable(ctx, 'read')).toBe(true);
    expect(await pulse.pulseJobsAvailable(ctx)).toBe(false);
    expect(await pulse.pulseJobOptions(ctx)).toEqual([]);
    expect(await pulse.pulseEarnedBilled(ctx, '2026-11-30')).toEqual([{ jobId: 'j1' }]);
    // What Pulse's repeating costs counted still flags a recurring bill draft (F-130): a read.
    expect(await pulse.pulseRepeatMonths(ctx, '2026-10', '2026-12')).toEqual(
      new Map([['2026-11:rent', { amountCents: '150000' }]]),
    );
    expect(await pulse.pulseReadyToBill(ctx, null)).toBeNull();
    expect(await pulse.pulseMonthState(ctx, '2026-11')).toBeNull();
    await pulse.notePulseLedgerChange(tx, ctx, 'doc-1');
    expect(mocks.emit).not.toHaveBeenCalled();
    const facts = await siblingFacts(ctx, '2026-11', 'http://pulse.test');
    expect(facts).toMatchObject({ pulse: null, pulseViewOnly: true });
  });

  it('locked: nothing from Pulse shows', async () => {
    mocks.access.pulse = 'locked';
    expect(await pulse.pulseJobsAvailable(ctx, 'read')).toBe(false);
    expect(await pulse.pulseEarnedBilled(ctx, '2026-11-30')).toBeNull();
    expect(await pulse.pulseRepeatMonths(ctx, '2026-10', '2026-12')).toBeNull();
    expect(await pulse.pulseJobLabels(ctx, [TASK])).toEqual(new Map());
    expect(await siblingFacts(ctx, '2026-11', 'http://pulse.test')).toMatchObject({
      pulse: null,
      pulseViewOnly: false,
    });
  });

  it('full: billing, the month state for the lock and change notes all work', async () => {
    mocks.access.pulse = 'full';
    expect(await pulse.pulseJobsAvailable(ctx)).toBe(true);
    expect(await pulse.pulseReadyToBill(ctx, null)).toEqual([{ jobId: 'j1' }]);
    expect(await pulse.pulseMonthState(ctx, '2026-11')).toMatchObject({ closed: false });
    expect((await pulse.pulseRepeatMonths(ctx, '2026-10', '2026-12'))?.size).toBe(1);
    await pulse.notePulseLedgerChange(tx, ctx, 'doc-1');
    expect(mocks.emit).toHaveBeenCalledTimes(1);
    expect(mocks.emit.mock.calls[0]?.[0]).toBe(tx);
    mocks.emit.mockRejectedValueOnce(Error('publication failed'));
    await expect(pulse.notePulseLedgerChange(tx, ctx, 'doc-2')).rejects.toThrow('publication failed');
    expect(await siblingFacts(ctx, '2026-11', 'http://pulse.test')).toMatchObject({ pulseViewOnly: false });
  });
});

describe('Projects', () => {
  it('view only: task chips already made still show; making a task and billing programs wait', async () => {
    mocks.access.projects = 'read_only';
    expect(await projects.projectsAvailable(ctx, 'read')).toBe(true);
    expect(await projects.projectsAvailable(ctx)).toBe(false);
    expect(await projects.projectsForTasks(ctx)).toEqual({ available: false });
    mocks.execute.mockResolvedValueOnce({ rows: [{ id: TASK, key: 'OPS', number: 7 }] });
    const links = await projects.closeTaskLinks(ctx, [TASK]);
    expect(links.get(TASK)).toEqual({ key: 'OPS-7', url: 'http://projects.test/p/OPS/7' });
  });

  it('locked: no chips, no tasks', async () => {
    mocks.access.projects = 'locked';
    expect(await projects.projectsAvailable(ctx, 'read')).toBe(false);
    expect(await projects.closeTaskLinks(ctx, [TASK])).toEqual(new Map());
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it('full: the picker offers projects to make a task in', async () => {
    mocks.access.projects = 'full';
    expect(await projects.projectsForTasks(ctx)).toMatchObject({ available: true });
  });
});

describe('WMS', () => {
  it('view only: bills are not drafted and no new match is offered; matches are still checked and the checklist still reads', async () => {
    mocks.access.wms = 'read_only';
    expect(await wmsBills.wmsBillSchema(ctx)).toBeNull();
    expect(await wmsBills.wmsBillSchema(ctx, 'read')).toBe('wms_test');
    expect(await wmsPos.wmsPurchaseSchema(ctx)).toBeNull();
    expect(await wmsPos.wmsPurchaseSchema(ctx, 'read')).toBe('wms_test');
    expect(await wmsPos.searchPoLines(ctx, 'PO')).toEqual([]);
    expect(await wmsPos.poLineFacts(ctx, [PO_LINE])).not.toBeNull();
    expect(await wmsPos.wmsBillsNotInvoiced(ctx, '2026-11')).not.toBeNull();
  });

  it('locked: nothing from the warehouse is read', async () => {
    mocks.access.wms = 'locked';
    expect(await wmsBills.wmsBillSchema(ctx, 'read')).toBeNull();
    expect(await wmsPos.poLineFacts(ctx, [PO_LINE])).toBeNull();
    expect(await wmsPos.wmsBillsNotInvoiced(ctx, '2026-11')).toBeNull();
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it('full: drafting and new matches work', async () => {
    mocks.access.wms = 'full';
    expect(await wmsBills.wmsBillSchema(ctx)).toBe('wms_test');
    expect(await wmsPos.wmsPurchaseSchema(ctx)).toBe('wms_test');
  });
});

describe('Crew and CRM', () => {
  it('a view only Crew still checks agency bills; a write would wait', async () => {
    mocks.access.crew = 'read_only';
    expect(await crew.crewAvailability(ctx, 'read')).toEqual({ available: true });
    expect(await crew.crewAvailability(ctx)).toEqual({ available: false });
    mocks.access.crew = 'locked';
    expect(await crew.crewAvailability(ctx, 'read')).toEqual({ available: false });
  });

  it('a view only CRM is found, but Add from CRM needs full access', async () => {
    mocks.access.crm = 'read_only';
    expect(await crm.crmIsReady(ctx, 'read')).toBe(true);
    expect(await crm.crmIsReady(ctx)).toBe(false);
    mocks.access.crm = 'full';
    expect(await crm.crmIsReady(ctx)).toBe(true);
  });
});

describe('Connected apps', () => {
  const statuses = async () =>
    Object.fromEntries((await connectedApps(ctx)).map((app) => [app.key, app.status]));

  it('shows the latest approved agency hours only for readable Crew workspaces', async () => {
    const card = async () => (await connectedApps(ctx)).find((app) => app.key === 'crew');
    all('locked');
    expect(await card()).toMatchObject({ lastOn: null, lastWhat: null });
    expect(mocks.approval).not.toHaveBeenCalled();
    all('read_only');
    expect(await card()).toMatchObject({
      status: 'view_only',
      lastOn: '2026-12-17',
      lastWhat: 'Last hours approved in Crew',
    });
    expect(mocks.approval).toHaveBeenCalledWith(expect.anything(), { orgId: ctx.orgId, timezone: 'UTC' });
  });

  it('shows a view only app as View only, not as missing from the plan', async () => {
    all('read_only');
    expect(await statuses()).toEqual({
      wms: 'view_only',
      pulse: 'view_only',
      projects: 'view_only',
      crm: 'view_only',
      crew: 'view_only',
      portal: 'on',
    });
  });

  it('full is Connected, locked is Not in your plan', async () => {
    all('full');
    expect(Object.values(await statuses())).toEqual(['on', 'on', 'on', 'on', 'on', 'on']);
    all('locked');
    expect(await statuses()).toMatchObject({
      wms: 'not_in_plan',
      pulse: 'not_in_plan',
      projects: 'not_in_plan',
      crm: 'not_in_plan',
      crew: 'not_in_plan',
    });
  });
});
