/**
 * The WMS on its own (docs/architecture/SUBSCRIPTION_LIFECYCLE.md section 4.2). Every partner app
 * is locked here, so each sibling gate answers "off", and the warehouse still does its work through
 * the real route pipeline (session, CSRF, plan gate, permission):
 *
 *  - FB-04: a bill is exported as a workbook, and "Send to Ledger" says Ledger is not set up.
 *  - FB-05: the assignee picker lists WMS users, and Crew is never asked for names.
 *  - FB-08: an order is taken by hand through `POST /api/orders` with no CRM or Projects record.
 */
import ExcelJS from 'exceljs';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/server/auth/context';
import { contractSchema, FEE_DEFAULTS, feeSchema } from '@/lib/grid-defs/organization/billing';
import { approveReports, calculateContracts } from '@/server/repositories/billing-reports';
import { createContract, createFee } from '@/server/repositories/billing';
import { orderInput } from '../foundation/domain/fixtures';
import { tempStore } from '../foundation-f6/fixtures';
import {
  asArray,
  call,
  closeWorld,
  cookieFor,
  current,
  openWorld,
  removeFilesRoot,
  req,
} from '../foundation-f7/harness';

const partners = vi.hoisted(() => ({ asked: [] as string[], bridgeCalls: 0 }));

// Every partner app is locked: the sibling rule answers "off" for reads and writes.
vi.mock('@/server/auth/entitlements', async (original) => ({
  ...(await original<typeof import('@/server/auth/entitlements')>()),
  wmsSiblingLevel: async (_db: unknown, _org: string, module: string) => {
    partners.asked.push(module);
    return 'off';
  },
  siblingAccessForOrg: async () => 'locked',
}));
vi.mock('@/server/api/db', () => {
  const get = async () => current().db;
  return { getAppDb: get, getPlatformDb: get, getTenantDbFor: get };
});
// A partner that is off is never read. Any bridge call fails the test through this counter.
vi.mock('@kitstak/crew-bridge', async (original) => ({
  ...(await original<typeof import('@kitstak/crew-bridge')>()),
  getPeopleForWmsUsers: async () => {
    partners.bridgeCalls += 1;
    return [];
  },
}));
vi.mock('@kitstak/events', async (original) => ({
  ...(await original<typeof import('@kitstak/events')>()),
  publishBill: async () => {
    partners.bridgeCalls += 1;
    return true;
  },
  publishBillChange: async () => undefined,
}));

const billingReports = await import('@/app/api/billing-reports/route');
const billLedger = await import('@/app/api/billing-reports/[id]/ledger/route');
const orders = await import('@/app/api/orders/route');
const assignees = await import('@/app/api/jobs/assignees/route');
const { crewNamesForWmsUsers } = await import('@/server/crew/crew-people');
const { queueExport, runExport } = await import('@/server/exports/runner');
const { createGenericProvider } = await import('@/server/exports/generic');
const { getGridExportDef } = await import('@/server/exports/grid-keys');
const { getModuleExportProvider } = await import('@/server/exports/providers');
const { buildAuthContext } = await import('@/server/auth/context');
const schema = await import('@/server/db/schema');

const NOW = new Date('2026-11-06T12:00:00.000Z');
const ORG = '11111111-1111-4111-8111-111111111111';

async function adminAuth(): Promise<AuthContext> {
  const w = current();
  const row = (await w.db.select().from(schema.users)).find((user) => user.id === w.userId);
  if (!row) throw new Error('The admin user is missing.');
  return await buildAuthContext(w.db, {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    userType: row.userType,
    allClients: row.allClients,
    isApiUser: row.isApiUser,
    sessionId: 's-test',
    sessionVersion: row.sessionVersion,
  } as Parameters<typeof buildAuthContext>[1]);
}

/** One approved bill for last month: a flat 50.00 account fee. */
async function makeBill(): Promise<{ id: string; number: string }> {
  const w = current();
  const auth = await adminAuth();
  const actor = { userId: w.userId, source: 'Web' };
  const contract = await createContract(
    w.db,
    auth,
    actor,
    contractSchema.parse({
      name: 'Standalone billing',
      clientId: w.clientId,
      warehouseId: w.warehouseId,
      calcStartDate: '2026-10-01',
      frequency: 'Monthly',
    }),
  );
  await createFee(
    w.db,
    auth,
    actor,
    contract.id,
    feeSchema.parse({
      ...FEE_DEFAULTS,
      name: 'Account',
      operationType: 'Recurring',
      feeBy: 'Recurring',
      chargeBy: 'Recurring',
      tiers: [{ fromQty: 1, toQty: null, rate: 50 }],
    }),
  );
  const report = (
    await calculateContracts(w.db, auth, actor, { ids: [contract.id], mode: 'lastClosed' }, NOW)
  ).reports[0]!;
  const approved = await approveReports(w.db, auth, actor, [report.reportId], { now: NOW });
  expect(approved.failed).toEqual([]);
  return { id: report.reportId, number: report.billNumber };
}

describe('the WMS with every partner app locked', () => {
  const files = tempStore();
  beforeEach(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    partners.asked = [];
    partners.bridgeCalls = 0;
    await openWorld();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    closeWorld();
  });
  afterAll(() => {
    files.cleanup();
    removeFilesRoot();
  });

  it('FB-04: exports the charges of a bill to a workbook and sends nothing to Ledger', async () => {
    const bill = await makeBill();
    const cookie = await cookieFor(current().userId);

    // "Send to Ledger" explains itself and sends nothing.
    const line = await call(
      billLedger.GET,
      req('GET', `/api/billing-reports/${bill.id}/ledger`, { cookie }),
      {
        id: bill.id,
      },
    );
    expect(line.status).toBe(200);
    expect(line.data).toMatchObject({ available: false, invoice: null });
    const sent = await call(
      billLedger.POST,
      req('POST', `/api/billing-reports/${bill.id}/ledger`, { cookie }),
      {
        id: bill.id,
      },
    );
    expect(sent.status).toBe(200);
    expect(sent.data).toEqual({
      sent: false,
      message: 'KitStak Ledger is not set up for this organization yet.',
    });
    expect(partners.bridgeCalls).toBe(0);

    // The export is the billing report list the user sees, written to a workbook.
    expect(getModuleExportProvider('billing-reports')).toBeNull();
    const def = getGridExportDef('billing-reports');
    if (!def) throw new Error('The billing report export is not registered.');
    const auth = await adminAuth();
    const task = await queueExport(current().db, { auth, gridKey: 'billing-reports', query: '' });
    const done = await runExport(current().db, task.id, {
      auth,
      provider: createGenericProvider(def),
      store: files.store,
      listFetcher: async (path, search) => {
        expect(path).toBe('/api/billing-reports');
        const listed = await call(billingReports.GET, req('GET', `${path}?${search.toString()}`, { cookie }));
        return listed.json;
      },
    });
    expect(done).toMatchObject({ status: 'completed', rowCount: 1 });
    const { record, bytes } = await files.store.read(current().db, done.fileId ?? '');
    expect(record.name).toMatch(/^Billing Report \d{4}-\d{2}-\d{2} \d{4}\.xlsx$/);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(bytes) as unknown as ExcelJS.Buffer);
    const sheet = workbook.worksheets[0]!;
    const cells: unknown[] = [];
    sheet.eachRow((row) => row.eachCell((cell) => cells.push(cell.value)));
    expect(cells).toContain(bill.number);
    expect(cells).toContain(50);
  });

  it('FB-05: the assignee picker is the WMS user list and Crew is never read', async () => {
    const w = current();
    const cookie = await cookieFor(w.userId);
    const found = await call(
      assignees.GET,
      req('GET', `/api/jobs/assignees?warehouseId=${w.warehouseId}&q=ope`, { cookie }),
    );
    expect(found.status).toBe(200);
    expect(asArray(found.data).map((row) => row.id)).toContain(w.operatorId);
    expect(asArray(found.data).find((row) => row.id === w.operatorId)?.label).toBe('Operator');

    // Names stay the warehouse's own: the Crew lookup answers nothing and the bridge is not called.
    const names = await crewNamesForWmsUsers(ORG, [w.operatorId], async () => ({}) as never);
    expect(names.size).toBe(0);
    expect(partners.asked).toContain('crew');
    expect(partners.bridgeCalls).toBe(0);
  });

  it('FB-08: an order is taken by hand with no CRM or Projects record', async () => {
    const w = current();
    const cookie = await cookieFor(w.userId);
    const body = orderInput(w, [{ productId: w.productId, quantity: 3 }]);
    const made = await call(orders.POST, req('POST', '/api/orders', { cookie, body }));
    expect(made.status).toBe(201);
    const id = (made.data as { id: string }).id;
    const [row] = (await w.db.select().from(schema.shipmentOrders)).filter((order) => order.id === id);
    expect(row).toMatchObject({ status: 'Open', clientId: w.clientId });

    const listed = await call(orders.GET, req('GET', '/api/orders?view=backlog', { cookie }));
    expect(listed.status).toBe(200);
    expect(asArray(listed.data).map((order) => order.id)).toContain(id);

    // An order request that no partner issued is refused. The order by hand above needed none.
    const handoff = await call(
      orders.POST,
      req('POST', '/api/orders?orderRequest=33333333-3333-4333-8333-333333333333', { cookie, body }),
    );
    expect(handoff.status).toBe(400);
    expect(handoff.json.error).toMatchObject({
      code: 'VALIDATION',
      message: 'This order request is unavailable.',
    });
  });
});
