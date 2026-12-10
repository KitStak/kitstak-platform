/**
 * The temp agency hours check against Crew (docs/ledger/SPEC.md 4.7.3) on the real database, with the
 * Crew bridge answers mocked: with Crew the agency bill shows billed hours against Crew's approved
 * hours; without Crew there is no comparison row, only the Connect Crew note.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const bridge = vi.hoisted(() => ({
  installed: true,
  hours: '396.00',
  calls: 0,
  /** When set, Crew has rows only for the week that starts on this day (a Sunday week, say). */
  onlyWeek: null as string | null,
}));

vi.mock('@kitstak/crew-bridge', async (original) => ({
  ...(await original<typeof import('@kitstak/crew-bridge')>()),
  crewAvailability: async () => ({ installed: bridge.installed }),
  getAgencyHours: async (_db: unknown, input: { orgId: string; weekStart: string; vendorId?: string }) => {
    bridge.calls += 1;
    if (!bridge.installed) return { available: false, reason: 'not_installed' };
    if (bridge.onlyWeek && input.weekStart !== bridge.onlyWeek) return { available: true, rows: [] };
    return {
      available: true,
      rows: [
        {
          vendorId: input.vendorId,
          vendorName: 'Temp Agency',
          weekStart: input.weekStart,
          hours: bridge.hours,
          people: [{ personId: 'p1', number: '1001', name: 'Maria L', agencyRef: null, hours: bridge.hours }],
          weeksWaiting: 0,
        },
      ],
    };
  },
}));

import { dbGuardStatus } from '@/server/db/system';
import { ensureLedgerSetup } from '@/server/domain/setup';
import { createVendor } from '@/server/domain/vendors';
import { createBill } from '@/server/domain/bills';
import { getBillDetail } from '@/server/domain/bill-reads';
import { crewAvailability, readAgencyHours } from '@/server/domain/crew-hours';
import { addDays, todayInZone } from '@/lib/dates';
import type { DomainContext } from './_shared';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';

const ready = (await databaseReady()) && (await dbGuardStatus()).ready;
const today = todayInZone('UTC');
const WEEK = '2026-11-22';

describe.skipIf(!ready)('agency hours check against Crew', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let billId: string;
  let supplierBillId: string;
  let mondayBillId: string;

  beforeAll(async () => {
    org = await createTestOrg('crew agency check');
    owner = await org.member('owner', 'Agency Owner');
    await ensureLedgerSetup(org.orgId);
    const accounts = await org.query<{ id: string }>(
      `select id from ledger.accounts where org_id = $1 and number = '5200'`,
      [org.orgId],
    );
    const accountId = accounts[0]!.id;
    const vendor = (name: string, kinds: ('supplier' | 'temp_agency')[]) =>
      createVendor(owner, {
        name,
        kinds,
        email: null,
        phone: null,
        address: null,
        notes: null,
        termsId: null,
        defaultAccountId: accountId,
        tracks1099: false,
        w9OnFile: false,
      });
    const agency = await vendor('Temp Agency', ['temp_agency']);
    const supplier = await vendor('Box Supplier', ['supplier']);
    const line = [
      { description: 'Labor', accountId, quantity: null, unitPrice: null, amountCents: BigInt(800000) },
    ];
    const base = {
      kind: 'bill' as const,
      vendorRef: null,
      billDate: addDays(today, -3),
      dueDate: null,
      termsId: null,
      memo: null,
      lines: line,
    };
    billId = (
      await createBill(owner, { ...base, vendorId: agency, agencyWeekStart: WEEK, billedHours: '412.00' })
    ).id;
    supplierBillId = (await createBill(owner, { ...base, vendorId: supplier })).id;
    mondayBillId = (
      await createBill(owner, {
        ...base,
        vendorId: agency,
        vendorRef: 'WEEK-1123',
        lines: [{ ...line[0]!, amountCents: BigInt(813700) }],
        agencyWeekStart: '2026-11-23',
        billedHours: '412.00',
      })
    ).id;
  });

  afterAll(async () => org?.destroy());

  beforeEach(() => {
    bridge.installed = true;
    bridge.hours = '396.00';
    bridge.calls = 0;
    bridge.onlyWeek = null;
  });

  it('with Crew: shows billed hours against Crew approved hours on the agency bill', async () => {
    expect(await crewAvailability(owner)).toEqual({ available: true });
    const detail = await getBillDetail(owner, billId);
    expect(detail!.agency).toEqual({
      crewConnected: true,
      headline: 'Agency billed 412 hours. Crew recorded 396.',
      detail:
        'That is 16 hours more than Crew approved for this agency that week. This warns; it does not block approval.',
      flagged: true,
    });
    bridge.hours = '412.00';
    expect((await getBillDetail(owner, billId))!.agency).toMatchObject({
      crewConnected: true,
      flagged: false,
      detail: 'The hours match.',
    });
  });

  it('without Crew: no comparison row, and Crew is never asked for hours', async () => {
    bridge.installed = false;
    expect(await crewAvailability(owner)).toEqual({ available: false });
    expect(await readAgencyHours(owner, { vendorId: owner.orgId, weekStart: WEEK })).toEqual({
      available: false,
    });
    expect((await getBillDetail(owner, billId))!.agency).toEqual({ crewConnected: false });
    expect(bridge.calls).toBe(0);
  });

  it('a Monday bill week reads the Crew week that holds it, when Crew weeks start on Sunday', async () => {
    bridge.onlyWeek = '2026-11-22';
    expect(
      await readAgencyHours(owner, {
        vendorId: (await getBillDetail(owner, mondayBillId))!.vendor.id,
        weekStart: '2026-11-23',
      }),
    ).toMatchObject({ available: true, hours: '396.00', crewWeekStart: '2026-11-22' });
    const agency = (await getBillDetail(owner, mondayBillId))!.agency;
    expect(agency).toMatchObject({
      crewConnected: true,
      headline: 'Agency billed 412 hours. Crew recorded 396.',
      flagged: true,
    });
    expect(agency && 'detail' in agency ? agency.detail : '').toMatch(
      /Crew weeks start on Sunday, so this uses the Crew week of Nov 22, 2026\.$/,
    );
  });

  it('no Crew rows for the agency in any week that can hold the bill week: Crew recorded 0', async () => {
    bridge.onlyWeek = '2026-10-01';
    const vendorId = (await getBillDetail(owner, mondayBillId))!.vendor.id;
    bridge.calls = 0;
    expect(await readAgencyHours(owner, { vendorId, weekStart: '2026-11-23' })).toMatchObject({
      available: true,
      hours: '0.00',
      crewWeekStart: '2026-11-23',
    });
    expect(bridge.calls).toBe(7);
  });

  it('a bill that is not from a temp agency has no agency row', async () => {
    expect((await getBillDetail(owner, supplierBillId))!.agency).toBeNull();
  });
});
