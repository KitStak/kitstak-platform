/**
 * Ledger inside the WMS under the sibling rule (CR-4, F-127): the bill's Ledger line is a read, so a
 * view only Ledger still shows it, read only, with no "Send to Ledger". Sending is a write: it needs
 * Ledger at full access and the server refuses it while Ledger is view only (OR-103). A locked
 * Ledger is off for both.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppDb } from '@/server/api/db';
import type { AuthContext } from '@/server/auth/context';

type Access = 'full' | 'read_only' | 'locked';
const ORG = '11111111-1111-4111-8111-111111111111';
const BILL = '22222222-2222-4222-8222-222222222222';
const mocks = vi.hoisted(() => ({
  access: 'full' as Access,
  installed: true,
  invoice: true,
  sent: [] as unknown[],
}));

vi.mock('@kitstak/entitlements', async (original) => ({
  ...(await original<typeof import('@kitstak/entitlements')>()),
  getEntitlements: async () => ({ ledger: true }),
}));
vi.mock('@/server/auth/credentials', () => ({ warehouseOrgId: async () => ORG }));
vi.mock('@/server/auth/entitlements', () => ({
  entitlementsAllowAll: () => false,
  siblingAccessForOrg: async () => mocks.access,
}));
vi.mock('@/server/repositories/billing-reports', () => ({
  loadReport: async () => ({
    id: BILL,
    billNumber: 'B-1001',
    version: 1,
    totalPrice: 94.98,
    clientId: 'client',
    periodStart: '2026-11-01',
    periodEnd: '2026-11-30',
    billStatus: 'Approved',
    exportedToIntegration: false,
  }),
}));
vi.mock('@kitstak/ledger-bridge', () => ({
  ledgerAvailability: async () =>
    mocks.installed ? { available: true } : { available: false, reason: 'not_installed' },
  ledgerUrls: (base: string) => ({ home: () => `${base}/` }),
  getInvoiceForSource: async () =>
    mocks.invoice
      ? {
          invoiceId: 'i1',
          number: 'INV-1042',
          status: 'sent',
          issueDate: '2026-12-01',
          totalCents: '1000',
          moneyHidden: false,
          path: '/invoices/INV-1042',
        }
      : null,
  emitLedgerEvent: async (_db: unknown, note: unknown) => {
    mocks.sent.push(note);
    return true;
  },
  wmsBillsInLedger: async () => ({ available: true, held: {} }),
}));

const { billLedgerStatus, sendBillToLedger, LEDGER_VIEW_ONLY_MESSAGE } = await import('./bridge');

const db = { transaction: async (fn: (sp: unknown) => unknown) => await fn(db) } as unknown as AppDb;
const auth = { user: { id: '55555555-5555-4555-8555-555555555555' }, scope: {} } as unknown as AuthContext;

describe('the bill Ledger line and Send to Ledger by Ledger access', () => {
  beforeEach(() => {
    mocks.access = 'full';
    mocks.installed = true;
    mocks.invoice = true;
    mocks.sent = [];
  });

  it('a full Ledger shows the line and takes the bill', async () => {
    expect(await billLedgerStatus(db, auth, BILL)).toMatchObject({
      available: true,
      readOnly: false,
      invoice: { number: 'INV-1042', status: 'sent' },
    });
    const execute = vi.fn().mockResolvedValue({ rows: [] });
    expect(await sendBillToLedger({ ...db, execute } as unknown as AppDb, auth, BILL)).toMatchObject({
      sent: true,
    });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(mocks.sent).toEqual([]);
  });

  it('keeps a view only Ledger out of the outbox', async () => {
    vi.stubEnv('KITSTAK_BILL_OUTBOX', '1');
    mocks.access = 'read_only';
    const execute = vi.fn();
    try {
      await expect(sendBillToLedger({ ...db, execute } as unknown as typeof db, auth, BILL)).rejects.toThrow(
        LEDGER_VIEW_ONLY_MESSAGE,
      );
      expect(execute).not.toHaveBeenCalled();
      expect(mocks.sent).toHaveLength(0);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('publishes inside the authorized transaction and propagates a failed insert', async () => {
    vi.stubEnv('KITSTAK_BILL_OUTBOX', '1');
    const execute = vi
      .fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockRejectedValueOnce(Error('outbox unavailable'));
    try {
      expect(await sendBillToLedger({ ...db, execute } as unknown as typeof db, auth, BILL)).toMatchObject({
        sent: true,
      });
      await expect(sendBillToLedger({ ...db, execute } as unknown as typeof db, auth, BILL)).rejects.toThrow(
        'outbox unavailable',
      );
      expect(mocks.sent).toHaveLength(0);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it('a view only Ledger still shows the line, read only (AF-18)', async () => {
    mocks.access = 'read_only';
    expect(await billLedgerStatus(db, auth, BILL)).toMatchObject({
      available: true,
      readOnly: true,
      invoice: { number: 'INV-1042', status: 'sent', url: expect.stringContaining('/invoices/INV-1042') },
    });
    mocks.invoice = false;
    expect(await billLedgerStatus(db, auth, BILL)).toMatchObject({
      available: true,
      readOnly: true,
      invoice: null,
    });
  });

  it('a view only Ledger refuses Send to Ledger on the server and leaves no note (OR-103)', async () => {
    mocks.access = 'read_only';
    mocks.invoice = false;
    await expect(sendBillToLedger(db, auth, BILL)).rejects.toMatchObject({
      code: 'INVALID_STATE',
      message: LEDGER_VIEW_ONLY_MESSAGE,
    });
    expect(mocks.sent).toEqual([]);
  });

  it('a locked Ledger hides the line and takes nothing', async () => {
    mocks.access = 'locked';
    expect(await billLedgerStatus(db, auth, BILL)).toMatchObject({
      available: false,
      readOnly: false,
      invoice: null,
    });
    expect(await sendBillToLedger(db, auth, BILL)).toMatchObject({ sent: false });
    expect(mocks.sent).toEqual([]);
  });

  it('no Ledger in the database hides the line', async () => {
    mocks.installed = false;
    expect(await billLedgerStatus(db, auth, BILL)).toMatchObject({ available: false, invoice: null });
    expect(await sendBillToLedger(db, auth, BILL)).toMatchObject({ sent: false });
  });
});

it('orders bill changes in the warehouse transaction and propagates changes that failed to publish', async () => {
  vi.stubEnv('KITSTAK_BILL_CHANGES_OUTBOX', '1');
  mocks.installed = true;
  mocks.sent = [];
  const { noteBillChanges } = await import('./bill-changes');
  const execute = vi
    .fn()
    .mockResolvedValueOnce({ rows: [] })
    .mockRejectedValueOnce(Error('failed publication'));
  try {
    const tx = { ...db, execute } as unknown as AppDb;
    const notes = [{ id: BILL, billNumber: 'W1', change: 'approved' }] as const;
    expect(await noteBillChanges(tx, notes)).toBe(1);
    await expect(noteBillChanges(tx, notes)).rejects.toThrow('failed publication');
    expect(mocks.sent).toHaveLength(0);
  } finally {
    vi.unstubAllEnvs();
  }
});
