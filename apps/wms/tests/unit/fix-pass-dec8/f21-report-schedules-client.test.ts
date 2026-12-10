/**
 * Fix list F-21 (P1, Report Hub / Schedules): a schedule can be limited to one client, so
 * "BGGLOW Transaction History daily" no longer emails every client's rows, and the hub has a
 * billing report (bill lines by client and period) that can be scheduled.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '@/server/db/schema';
import { buildAuthContext, type AuthContext } from '@/server/auth/context';
import { EMPTY_GRID_QUERY, parseGridQuery, type GridQuery } from '@/server/query/grid-query';
import { contractSchema, FEE_DEFAULTS, feeSchema } from '@/lib/grid-defs/organization/billing';
import { BILLING_LINES_DEF } from '@/lib/grid-defs/reports/billing';
import { REPORT_CATALOG } from '@/lib/grid-defs/reports/catalog';
import { eq } from 'drizzle-orm';
import { calculateContracts } from '@/server/repositories/billing-reports';
import { createContract, createFee } from '@/server/repositories/billing';
import { listBillingLines } from '@/server/repositories/reports-billing';
import {
  createSchedule,
  deliverSchedule,
  SCHEDULABLE,
  updateSchedule,
} from '@/server/repositories/reports-schedules';
import { createWorld, type World } from '../foundation/domain/fixtures';

let w: World;
let auth: AuthContext;
const actor = () => ({ userId: w.userId, source: 'Web' });
const q = (qs = ''): GridQuery => ({ ...EMPTY_GRID_QUERY, ...parseGridQuery(qs).query, pageSize: 500 });
const now = new Date('2026-12-08T15:00:00.000Z');

beforeEach(async () => {
  w = await createWorld();
  const user = (await w.db.select().from(schema.users))[0]!;
  auth = await buildAuthContext(w.db, {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    userType: user.userType,
    allClients: true,
    isApiUser: false,
    sessionId: 't',
    sessionVersion: 0,
    sessionExpiresAt: '',
  } as never);
});
afterEach(() => w.close());

/** A monthly contract for the client with `fees` recurring fees, billed for November. */
async function billClient(clientId: string, fees: number): Promise<string> {
  const c = await createContract(
    w.db,
    auth,
    actor(),
    contractSchema.parse({
      name: `Contract ${clientId.slice(0, 6)}`,
      clientId,
      warehouseId: w.warehouseId,
      calcStartDate: '2026-11-01',
      frequency: 'Monthly',
    }),
  );
  for (let i = 0; i < fees; i += 1)
    await createFee(
      w.db,
      auth,
      actor(),
      c.id,
      feeSchema.parse({
        ...FEE_DEFAULTS,
        name: `Fee ${i + 1}`,
        operationType: 'Recurring',
        feeBy: 'Recurring',
        chargeBy: 'Recurring',
        tiers: [{ fromQty: 1, toQty: null, rate: 10 * (i + 1) }],
      }),
    );
  const out = await calculateContracts(w.db, auth, actor(), { ids: [c.id], mode: 'lastClosed' }, now);
  expect(out.failed).toEqual([]);
  return out.reports[0]!.reportId;
}

const noMail = async () => ({ transport: 'log' as const, delivered: false });

describe('F-21: billing lines report', () => {
  it('is in the Report Hub and can be scheduled', () => {
    const items = REPORT_CATALOG.flatMap((g) => g.items);
    expect(items.find((i) => i.href === '/reports/billing-lines')?.description).not.toBe('');
    expect(SCHEDULABLE.has(BILLING_LINES_DEF.gridKey)).toBe(true);
  });

  it('lists bill lines by client and period, never canceled bills', async () => {
    await billClient(w.clientId, 2);
    const other = await billClient(w.otherClientId, 1);
    const all = await listBillingLines(w.db, auth, q());
    expect(all.total).toBe(3);
    expect(all.rows[0]).toMatchObject({
      periodStart: '2026-11-01',
      periodEnd: '2026-11-30',
      billStatus: 'Draft',
    });
    const mine = await listBillingLines(w.db, auth, q(`f.clientId=in:${w.clientId}`));
    expect(mine.rows.map((r) => r.feeName).sort()).toEqual(['Fee 1', 'Fee 2']);
    expect(mine.rows.reduce((n, r) => n + Number(r.amount), 0)).toBe(30);
    await w.db
      .update(schema.billingReports)
      .set({ billStatus: 'Canceled' })
      .where(eq(schema.billingReports.id, other));
    expect((await listBillingLines(w.db, auth, q())).total).toBe(2);
  });
});

describe('F-21: client-limited schedules', () => {
  const schedule = async (clientId?: string | null) =>
    await createSchedule(
      w.db,
      auth,
      {
        gridKey: BILLING_LINES_DEF.gridKey,
        name: 'Billing daily',
        query: '',
        frequency: 'daily',
        time: '06:00',
        timeZone: 'America/New_York',
        format: 'csv',
        recipients: ['ops@example.com'],
        ...(clientId !== undefined ? { clientId } : {}),
      },
      now,
    );

  it("sends only the chosen client's rows", async () => {
    await billClient(w.clientId, 2);
    await billClient(w.otherClientId, 1);
    const everyone = await schedule();
    expect(everyone.clientId ?? null).toBeNull();
    const one = await schedule(w.clientId);
    expect(one.clientId).toBe(w.clientId);
    expect(one.clientName).toBeTruthy();
    const deps = { now, store: w.files, mail: noMail as never, baseUrl: 'https://wms.test' };
    expect((await deliverSchedule(w.db, auth.user.id, everyone, deps)).rows).toBe(3);
    const r = await deliverSchedule(w.db, auth.user.id, one, deps);
    expect(r).toMatchObject({ status: 'ok', rows: 2 });
    // Switching the client, or clearing it, takes effect on the next delivery.
    const switched = await updateSchedule(w.db, auth, one.id, { clientId: w.otherClientId }, now);
    expect((await deliverSchedule(w.db, auth.user.id, switched, deps)).rows).toBe(1);
    const cleared = await updateSchedule(w.db, auth, one.id, { clientId: null }, now);
    expect(cleared.clientId).toBeNull();
    expect((await deliverSchedule(w.db, auth.user.id, cleared, deps)).rows).toBe(3);
  });

  it('refuses an unknown client, and never falls back to every client when the owner loses it', async () => {
    await expect(schedule('no-such-client')).rejects.toThrow(/Pick a client you can see/);
    const one = await schedule(w.clientId);
    const r = await deliverSchedule(
      w.db,
      auth.user.id,
      { ...one, clientId: 'gone-client', clientName: 'Gone Inc' },
      { now, store: w.files, mail: noMail as never },
    );
    expect(r).toMatchObject({ status: 'error', rows: 0, message: 'The owner can no longer see Gone Inc' });
  });
});
