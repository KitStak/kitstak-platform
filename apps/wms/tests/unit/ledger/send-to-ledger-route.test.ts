/**
 * "Send to Ledger" on a WMS bill (docs/ledger/SPEC.md 9.3), through the real route pipeline
 * (session, CSRF, permission, params): `POST /api/billing-reports/[id]/ledger` sends an approved bill
 * and `GET` reads which Ledger invoice it is on ("On invoice"). Ledger itself is not in this test
 * database, so @kitstak/ledger-bridge is stood in for: first "not installed" (the bill shows no Ledger
 * line and nothing is sent), then installed (the note is left and the invoice link comes back). A bill
 * exported to accounting is refused (F-125: a bill is invoiced in one place only).
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/server/auth/context';
import { contractSchema, FEE_DEFAULTS, feeSchema } from '@/lib/grid-defs/organization/billing';
import { approveReports, calculateContracts } from '@/server/repositories/billing-reports';
import { createContract, createFee } from '@/server/repositories/billing';
import {
  call,
  closeWorld,
  cookieFor,
  current,
  expectGuarded,
  openWorld,
  removeFilesRoot,
  req,
} from '../foundation-f7/harness';

const bridge = vi.hoisted(() => ({
  installed: false,
  publishBill: vi.fn<(db: unknown, input: Record<string, unknown>) => Promise<boolean>>(async () => true),
  getInvoiceForSource: vi.fn<
    (db: unknown, who: unknown, source: { type: string; id: string }) => Promise<unknown>
  >(async () => null),
}));

vi.mock('@kitstak/events', async (original) => ({
  ...(await original<typeof import('@kitstak/events')>()),
  publishBill: bridge.publishBill,
  publishBillChange: vi.fn(async () => undefined),
}));

vi.mock('@/server/api/db', () => {
  const get = async () => current().db;
  return { getAppDb: get, getPlatformDb: get, getTenantDbFor: get };
});

vi.mock('@kitstak/ledger-bridge', async (importOriginal) => {
  const real = await importOriginal<typeof import('@kitstak/ledger-bridge')>();
  return {
    ...real,
    ledgerAvailability: async () =>
      bridge.installed ? { available: true } : { available: false, reason: 'not_installed' },

    getInvoiceForSource: bridge.getInvoiceForSource,
  };
});

const route = await import('@/app/api/billing-reports/[id]/ledger/route');
const URL_OF = (id: string) => `/api/billing-reports/${id}/ledger`;
const NOW = new Date('2026-11-06T12:00:00.000Z');

/** One calculated bill for last month; approved unless asked not to. */
async function makeBill(approve: boolean): Promise<{ id: string; number: string }> {
  const w = current();
  const scope = { warehouseIds: [w.warehouseId], clientIds: 'all' as const };
  const auth = {
    scope,
    viewScope: scope,
    permissions: new Set<string>(),
    restrictions: [],
    user: { id: w.userId },
    context: { warehouseId: null, clientId: null },
  } as unknown as AuthContext;
  const actor = { userId: w.userId, source: 'Web' };
  const contract = await createContract(
    w.db,
    auth,
    actor,
    contractSchema.parse({
      name: `Ledger ${Math.random()}`,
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
  if (approve) {
    const approved = await approveReports(w.db, auth, actor, [report.reportId], { now: NOW });
    expect(approved.failed).toEqual([]);
  }
  return { id: report.reportId, number: report.billNumber };
}

describe('Send to Ledger on a WMS bill', () => {
  beforeEach(async () => {
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '1');
    vi.stubEnv('NEXT_PUBLIC_LEDGER_URL', 'http://ledger.localhost:3700/');
    bridge.installed = false;
    bridge.publishBill.mockClear();
    bridge.getInvoiceForSource.mockReset().mockResolvedValue(null);
    await openWorld();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    closeWorld();
  });
  afterAll(() => removeFilesRoot());

  it('shows no Ledger line and sends nothing when Ledger is not here', async () => {
    const bill = await makeBill(true);
    const cookie = await cookieFor(current().userId);
    const status = await call(route.GET, req('GET', URL_OF(bill.id), { cookie }), { id: bill.id });
    expect(status.status).toBe(200);
    expect(status.data).toEqual({
      available: false,
      readOnly: false,
      invoice: null,
      ledgerUrl: 'http://ledger.localhost:3700/',
    });
    const sent = await call(route.POST, req('POST', URL_OF(bill.id), { cookie }), { id: bill.id });
    expect(sent.status).toBe(200);
    expect(sent.data).toEqual({
      sent: false,
      message: 'KitStak Ledger is not set up for this organization yet.',
    });
    expect(bridge.publishBill).not.toHaveBeenCalled();
  });

  it('refuses a bill that is not approved yet', async () => {
    bridge.installed = true;
    const bill = await makeBill(false);
    const sent = await call(
      route.POST,
      req('POST', URL_OF(bill.id), { cookie: await cookieFor(current().userId) }),
      { id: bill.id },
    );
    expect(sent.status).toBe(400);
    expect(JSON.stringify(sent.json)).toContain('Approve the bill first');
    expect(bridge.publishBill).not.toHaveBeenCalled();
  });

  it('refuses a bill exported to accounting: it is invoiced there, never in Ledger too (F-125)', async () => {
    bridge.installed = true;
    const bill = await makeBill(true);
    bridge.publishBill.mockClear();
    await current().t.pg.query(`update billing_reports set exported_to_integration = true where id = $1`, [
      bill.id,
    ]);
    const sent = await call(
      route.POST,
      req('POST', URL_OF(bill.id), { cookie: await cookieFor(current().userId) }),
      { id: bill.id },
    );
    expect(sent.status).toBe(400);
    expect(JSON.stringify(sent.json)).toContain(
      `Bill ${bill.number} was exported to accounting, so it does not go to Ledger. A bill is invoiced in one place only.`,
    );
    expect(bridge.publishBill).not.toHaveBeenCalled();
  });

  it('sends an approved bill, then reads the invoice it is on', async () => {
    bridge.installed = true;
    const bill = await makeBill(true);
    // Approving left its own `wms_bill_changed` note (F-119); only the send is looked at here.
    bridge.publishBill.mockClear();
    const cookie = await cookieFor(current().userId);
    const sent = await call(route.POST, req('POST', URL_OF(bill.id), { cookie }), { id: bill.id });
    expect(sent.status).toBe(200);
    expect(sent.data).toMatchObject({ sent: true });
    expect((sent.data as { message: string }).message).toContain(
      `Bill ${bill.number} is on its way to Ledger`,
    );
    expect(bridge.publishBill).toHaveBeenCalledTimes(1);
    expect(bridge.publishBill.mock.calls[0]![1]).toMatchObject({
      payload: { billId: bill.id, billNumber: bill.number },
    });

    const before = await call(route.GET, req('GET', URL_OF(bill.id), { cookie }), { id: bill.id });
    expect(before.data).toMatchObject({ available: true, invoice: null });

    bridge.getInvoiceForSource.mockResolvedValue({
      number: 'INV-1050',
      status: 'sent',
      statusLabel: 'Sent',
      path: '/invoices/INV-1050',
      totalCents: '5000',
      balanceCents: '5000',
    });
    const after = await call(route.GET, req('GET', URL_OF(bill.id), { cookie }), { id: bill.id });
    expect(after.data).toMatchObject({
      available: true,
      readOnly: false,
      invoice: { number: 'INV-1050', url: 'http://ledger.localhost:3700/invoices/INV-1050' },
    });
    expect(bridge.getInvoiceForSource.mock.calls.at(-1)![2]).toEqual({ type: 'wms_bill', id: bill.id });
  });

  it('lets only people who approve bills send one', async () => {
    bridge.installed = true;
    const bill = await makeBill(true);
    bridge.publishBill.mockClear();
    await expectGuarded(route.POST, 'POST', URL_OF(bill.id), undefined, { id: bill.id });
    expect(bridge.publishBill).not.toHaveBeenCalled();
  });
});
