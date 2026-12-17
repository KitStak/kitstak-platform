/**
 * The CRM follows the one sibling access rule (CR-4, F-127, AF-18): a view only Projects, Pulse,
 * Ledger or WMS still shows its data in the CRM, read only, with every action that writes into it
 * left out or refused; a locked sibling hides; a full sibling keeps every action. Stage events and
 * scans that write into a sibling need full access.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Access = 'full' | 'read_only' | 'locked';
const ORG = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const DEAL = '33333333-3333-4333-8333-333333333333';
const ACCOUNT = '44444444-4444-4444-8444-444444444444';
const CUSTOMER = '55555555-5555-4555-8555-555555555555';

const mocks = vi.hoisted(() => ({
  access: {} as Record<string, 'full' | 'read_only' | 'locked'>,
  rows: [] as unknown[],
  execRows: [] as unknown[],
  requireItem: vi.fn(),
  dealFacts: vi.fn(),
  workflow: vi.fn(async () => true),
  listLinkedWork: vi.fn(),
  createTaskFromExternal: vi.fn(),
  emitRecordStatusChange: vi.fn(),
  queueDealWonCheck: vi.fn(),
  getJobsForRecord: vi.fn(),
  getClientProfit: vi.fn(),
  emitBridgeEvent: vi.fn(),
  linkRecords: vi.fn(),
  findWmsTenantSchema: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('next/server', () => ({ after: () => undefined }));
vi.mock('@/server/db', () => ({ db: {} }));
vi.mock('@/server/env', () => ({
  env: {
    NEXT_PUBLIC_APP_URL: 'https://crm.test',
    NEXT_PUBLIC_PROJECTS_URL: 'https://projects.test',
    NEXT_PUBLIC_PULSE_URL: 'https://pulse.test',
    NEXT_PUBLIC_LEDGER_URL: 'https://ledger.test',
    BETTER_AUTH_SECRET: 'test-secret-not-real',
  },
}));
vi.mock('@/server/entitlements', async () => {
  const { siblingLevel } = await import('@kitstak/entitlements/sibling');
  return {
    orgCrmAccess: async () => 'full',
    orgSiblingLevel: async (_org: string, module: string, use: 'read' | 'write') =>
      siblingLevel(mocks.access[module] ?? 'locked', use),
  };
});
vi.mock('@kitstak/db/sales-workflows', () => ({ salesEnabled: mocks.workflow }));
vi.mock('../access', () => ({ requireItem: mocks.requireItem, requireBoard: vi.fn() }));
vi.mock('@kitstak/db/crm-deal-facts', () => ({ dealFacts: mocks.dealFacts }));
vi.mock('@kitstak/db/record-links', async (original) => ({
  ...(await original<typeof import('@kitstak/db/record-links')>()),
  linkRecords: mocks.linkRecords,
}));
vi.mock('@kitstak/db/wms-tenants', async (original) => ({
  ...(await original<typeof import('@kitstak/db/wms-tenants')>()),
  findWmsTenantSchema: mocks.findWmsTenantSchema,
}));
vi.mock('@kitstak/pm-bridge', async (original) => ({
  ...(await original<typeof import('@kitstak/pm-bridge')>()),
  pmAvailability: async () => ({ installed: true }),
  listLinkedWork: mocks.listLinkedWork,
  createTaskFromExternal: mocks.createTaskFromExternal,
  emitRecordStatusChange: mocks.emitRecordStatusChange,
  queueDealWonCheck: mocks.queueDealWonCheck,
}));
vi.mock('@kitstak/pulse-bridge', async (original) => ({
  ...(await original<typeof import('@kitstak/pulse-bridge')>()),
  pulseAvailability: async () => ({ installed: true }),
  getJobsForRecord: mocks.getJobsForRecord,
  getClientProfit: mocks.getClientProfit,
  emitBridgeEvent: mocks.emitBridgeEvent,
}));
vi.mock('@kitstak/ledger-bridge', async (original) => ({
  ...(await original<typeof import('@kitstak/ledger-bridge')>()),
  ledgerAvailability: async () => ({ available: true }),
}));

/** A drizzle-shaped fake: every select resolves to `mocks.rows`, every execute to `mocks.execRows`. */
function query() {
  const q: Record<string, unknown> = {};
  for (const method of ['from', 'innerJoin', 'leftJoin', 'where', 'orderBy', 'limit']) q[method] = () => q;
  q.then = (resolve: (rows: unknown[]) => unknown, reject: (error: unknown) => unknown) =>
    Promise.resolve(mocks.rows).then(resolve, reject);
  return q;
}
const fakeDb = {
  select: () => query(),
  execute: async () => ({ rows: mocks.execRows }),
  transaction: async (run: (tx: unknown) => unknown) => run(fakeDb),
};
const ctx = { db: fakeDb as never, orgId: ORG, userId: USER, roles: ['owner'] as never };

const deal = {
  item: {
    id: DEAL,
    name: 'Glove kitting',
    parentItemId: null,
    deletedAt: null,
    archivedAt: null,
    values: {},
  },
  board: { id: 'b-deals', kind: 'deals' },
};
const JOB = {
  id: 'job-1',
  number: 'J-101',
  name: 'Glove kitting',
  path: '/jobs/J-101',
  status: 'active',
  statusLabel: 'Running',
};
const OPEN_JOB = { ...JOB, id: 'job-2', number: 'J-102', path: '/jobs/J-102' };

const { getItemProjects, createItemTask, notifyProjectsOfStageChange } = await import('../projects-bridge');
const { getItemPulse, linkDealPulseJob, notifyPulseOfStageChange } = await import('../pulse-bridge');
const { ledgerOpen } = await import('../ledger-bridge');
const { getDealWmsClient } = await import('../deal-wms-client');
const { getItemWmsActivity, wmsBase } = await import('../wms-activity');
const { getCustomerLink } = await import('../wms-link');

function setAccess(module: string, access: Access) {
  mocks.access[module] = access;
}

beforeEach(() => {
  mocks.access = {};
  mocks.rows = [];
  mocks.execRows = [];
  mocks.requireItem.mockResolvedValue(deal);
  mocks.listLinkedWork.mockResolvedValue({ projects: [], tasks: [], openTasks: 0 });
  mocks.getJobsForRecord.mockImplementation(
    async (_db: unknown, _who: unknown, target: { type: string }) => ({
      available: true,
      moneyHidden: false,
      access: { canLog: true, canManageJobs: true },
      jobs: target.type === 'crm_deal' ? [JOB] : [JOB, OPEN_JOB],
      totals: null,
    }),
  );
  mocks.dealFacts.mockResolvedValue({
    valueCents: BigInt(120000),
    currency: 'USD',
    won: true,
    accountItemId: ACCOUNT,
    accountName: 'Gripwell',
    coreCustomerId: null,
  });
});

describe('Projects tab (crm.projects.tasks)', () => {
  it('a view only Projects shows linked work read only, with no link to start a project', async () => {
    setAccess('projects', 'read_only');
    const result = await getItemProjects(ctx, DEAL);
    expect(result).toMatchObject({ available: true, readOnly: true, createProjectUrl: null });
    expect(mocks.listLinkedWork).toHaveBeenCalled();
  });

  it('a full Projects keeps the start a project link', async () => {
    setAccess('projects', 'full');
    const result = await getItemProjects(ctx, DEAL);
    expect(result).toMatchObject({ available: true, readOnly: false });
    expect(result.createProjectUrl).toContain('https://projects.test/projects/new?');
  });

  it('a locked Projects hides the tab', async () => {
    setAccess('projects', 'locked');
    expect(await getItemProjects(ctx, DEAL)).toMatchObject({ available: false, reason: 'not_licensed' });
    expect(mocks.listLinkedWork).not.toHaveBeenCalled();
  });

  it('refuses a new task while Projects is view only, and says why', async () => {
    setAccess('projects', 'read_only');
    await expect(createItemTask(ctx, DEAL, { projectId: 'p-1', title: 'Order gloves' })).rejects.toThrow(
      /view only/,
    );
    setAccess('projects', 'locked');
    await expect(createItemTask(ctx, DEAL, { projectId: 'p-1', title: 'Order gloves' })).rejects.toThrow(
      /plan/,
    );
    expect(mocks.createTaskFromExternal).not.toHaveBeenCalled();
  });
});

describe('stage events into Projects (crm.projects.deal_won)', () => {
  const change = { itemId: ACCOUNT, columnKey: 'status', columnType: 'status' };

  it('sends nothing while Projects is view only or locked', async () => {
    mocks.execRows = [{ name: 'Gripwell', board_id: 'b-accounts', kind: 'accounts', slug: 'acme' }];
    for (const access of ['read_only', 'locked'] as const) {
      setAccess('projects', access);
      await notifyProjectsOfStageChange(ctx, change);
    }
    expect(mocks.emitRecordStatusChange).not.toHaveBeenCalled();
  });

  it('refreshes the links with full access', async () => {
    mocks.execRows = [{ name: 'Gripwell', board_id: 'b-accounts', kind: 'accounts', slug: 'acme' }];
    setAccess('projects', 'full');
    await notifyProjectsOfStageChange(ctx, change);
    expect(mocks.emitRecordStatusChange).toHaveBeenCalledTimes(2);
  });
});

describe('Pulse profit tab (crm.pulse.profit)', () => {
  it('a view only Pulse shows the jobs with every action off, whatever the Pulse role allows', async () => {
    setAccess('pulse', 'read_only');
    const result = await getItemPulse(ctx, DEAL);
    expect(result).toMatchObject({
      available: true,
      readOnly: true,
      canManageJobs: false,
      canLog: false,
      createJobUrl: null,
      linkableJobs: [],
    });
    expect(result.jobs).toHaveLength(1);
  });

  it('a full Pulse keeps the actions the role allows', async () => {
    setAccess('pulse', 'full');
    const result = await getItemPulse(ctx, DEAL);
    expect(result).toMatchObject({ readOnly: false, canManageJobs: true, canLog: true });
    expect(result.createJobUrl).not.toBeNull();
    expect(result.linkableJobs.map((job) => job.id)).toEqual(['job-2']);
  });

  it('a locked Pulse hides the tab', async () => {
    setAccess('pulse', 'locked');
    expect(await getItemPulse(ctx, DEAL)).toMatchObject({ available: false, reason: 'not_licensed' });
  });

  it('refuses to link a job while Pulse is view only', async () => {
    setAccess('pulse', 'read_only');
    await expect(linkDealPulseJob(ctx, DEAL, 'job-2')).rejects.toThrow(/view only/);
    setAccess('pulse', 'locked');
    await expect(linkDealPulseJob(ctx, DEAL, 'job-2')).rejects.toThrow(/not part of this workspace/);
    expect(mocks.linkRecords).not.toHaveBeenCalled();
  });

  it('links a job with full access', async () => {
    setAccess('pulse', 'full');
    mocks.linkRecords.mockResolvedValue({ id: 'link-1' });
    expect(await linkDealPulseJob(ctx, DEAL, 'job-2')).toEqual({ linkId: 'link-1', jobNumber: 'J-102' });
  });

  it('sends the stage event only with full access', async () => {
    for (const access of ['read_only', 'locked'] as const) {
      setAccess('pulse', access);
      await notifyPulseOfStageChange(ctx, DEAL, 'won');
    }
    expect(mocks.emitBridgeEvent).not.toHaveBeenCalled();
    setAccess('pulse', 'full');
    await notifyPulseOfStageChange(ctx, DEAL, 'won');
    expect(mocks.emitBridgeEvent).toHaveBeenCalledTimes(1);
  });
});

describe('Ledger gate (crm.ledger.balances)', () => {
  it('opens a view only Ledger for reads, read only, and not for writes', async () => {
    setAccess('ledger', 'read_only');
    expect(await ledgerOpen(ctx, 'read')).toEqual({ open: true, readOnly: true, reason: 'open' });
    expect(await ledgerOpen(ctx)).toEqual({ open: false, readOnly: false, reason: 'locked' });
  });

  it('a full Ledger is open for both; a locked one for neither', async () => {
    setAccess('ledger', 'full');
    expect(await ledgerOpen(ctx, 'read')).toEqual({ open: true, readOnly: false, reason: 'open' });
    expect(await ledgerOpen(ctx)).toEqual({ open: true, readOnly: false, reason: 'open' });
    setAccess('ledger', 'locked');
    expect((await ledgerOpen(ctx, 'read')).open).toBe(false);
  });
});

describe('WMS client on a won deal (F-29)', () => {
  const client = { id: CUSTOMER, code: 'GRIP', name: 'Gripwell', status: 'active' };

  it('offers orders only to writers with the same canonical customer', async () => {
    setAccess('wms', 'full');
    mocks.rows = [client];
    const facts = { won: true, accountItemId: ACCOUNT, accountName: 'Gripwell', coreCustomerId: CUSTOMER };
    mocks.dealFacts.mockResolvedValue(facts);
    const linked = await getDealWmsClient(ctx, DEAL);
    expect(linked).toMatchObject({ canOrder: true });
    mocks.workflow.mockResolvedValueOnce(false);
    expect(await getDealWmsClient(ctx, DEAL)).toMatchObject({ show: true, canOrder: false });
    expect(linked).not.toHaveProperty('matchedCustomerId');
    const viewer = { ...ctx, roles: ['viewer'] as const };
    expect(await getDealWmsClient(viewer, DEAL)).toMatchObject({ canOrder: false, show: true });
    mocks.dealFacts.mockResolvedValue({ ...facts, coreCustomerId: null });
    expect(await getDealWmsClient(ctx, DEAL)).toMatchObject({ canOrder: false });
    mocks.rows = [];
    expect(await getDealWmsClient(viewer, DEAL)).toMatchObject({ show: false });
  });

  it('a view only WMS still shows the linked client', async () => {
    setAccess('wms', 'read_only');
    mocks.rows = [client];
    expect(await getDealWmsClient(ctx, DEAL)).toMatchObject({ show: true, client: { code: 'GRIP' } });
  });

  it('a view only WMS offers no new client, since that writes into the WMS', async () => {
    setAccess('wms', 'read_only');
    expect(await getDealWmsClient(ctx, DEAL)).toMatchObject({ show: false });
  });

  it('a full WMS offers to start the client', async () => {
    setAccess('wms', 'full');
    const result = await getDealWmsClient(ctx, DEAL);
    expect(result.show).toBe(true);
    expect(result.newClientUrl).toContain(ACCOUNT);
  });

  it('a locked WMS hides it', async () => {
    setAccess('wms', 'locked');
    mocks.rows = [client];
    expect(await getDealWmsClient(ctx, DEAL)).toMatchObject({ show: false });
  });
});

describe('WMS reads (crm.wms.activity, crm.wms.client_link)', () => {
  const account = {
    item: {
      id: ACCOUNT,
      name: 'Gripwell',
      parentItemId: null,
      deletedAt: null,
      archivedAt: null,
      values: {},
    },
    board: { id: 'b-accounts', kind: 'accounts' },
  };

  it('warehouse activity passes the gate for a view only WMS and stops at a locked one', async () => {
    mocks.requireItem.mockResolvedValue(account);
    setAccess('wms', 'read_only');
    // Past the gate: the unlinked account answers not_linked, not not_licensed.
    expect((await getItemWmsActivity(ctx, ACCOUNT)).reason).toBe('not_linked');
    setAccess('wms', 'locked');
    expect((await getItemWmsActivity(ctx, ACCOUNT)).reason).toBe('not_licensed');
  });

  it('the orders and stock peek shows for a view only WMS and not for a locked one', async () => {
    mocks.requireItem.mockResolvedValue(account);
    mocks.rows = [{ id: CUSTOMER, code: 'GRIP', name: 'Gripwell', status: 'active' }];
    mocks.execRows = [{ n: 3 }];
    mocks.findWmsTenantSchema.mockResolvedValue('wms_11111111111141118111111111111111');
    setAccess('wms', 'read_only');
    expect(await getCustomerLink(ctx, ACCOUNT)).toMatchObject({
      customer: { code: 'GRIP' },
      ops: { openOrders: 3, onHandUnits: 3 },
    });
    mocks.findWmsTenantSchema.mockClear();
    setAccess('wms', 'locked');
    expect(await getCustomerLink(ctx, ACCOUNT)).toMatchObject({ customer: { code: 'GRIP' }, ops: null });
    expect(mocks.findWmsTenantSchema).not.toHaveBeenCalled();
  });
});

it('keeps all won deal destinations on the same protected Preview branch', async () => {
  vi.stubEnv('VERCEL_ENV', 'preview');
  vi.stubEnv('VERCEL_BRANCH_URL', 'crm-git-qa-won-routing-kitstakllc.vercel.app');
  try {
    setAccess('projects', 'full');
    setAccess('pulse', 'full');
    const suffix = '-git-qa-won-routing-kitstakllc.vercel.app';
    expect((await getItemProjects(ctx, DEAL)).createProjectUrl).toContain(
      'https://projects' + suffix + '/projects/new',
    );
    expect((await getItemPulse(ctx, DEAL)).createJobUrl).toContain('https://pulse' + suffix + '/');
    expect(wmsBase()).toBe('https://wms' + suffix);
    expect((await import('../programs-bridge')).projectsUrl()).toBe('https://projects' + suffix);
  } finally {
    vi.unstubAllEnvs();
  }
});
