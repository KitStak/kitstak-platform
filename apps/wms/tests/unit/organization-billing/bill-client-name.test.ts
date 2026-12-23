/**
 * DB-09: an approved bill keeps the client name it was approved with (tenant migration 0026).
 * A draft follows the client, and so does a bill moved back to Draft.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import * as schema from '@/server/db/schema';
import { dbAll, dbRun } from '@/server/db/sql';
import type { AuthContext } from '@/server/auth/context';
import { EMPTY_GRID_QUERY } from '@/server/query/grid-query';
import { contractSchema, FEE_DEFAULTS, feeSchema } from '@/lib/grid-defs/organization/billing';
import {
  approveReports,
  calculateContracts,
  cancelReports,
  getReport,
  listReports,
  updateReportInfo,
} from '@/server/repositories/billing-reports';
import { createContract, createFee } from '@/server/repositories/billing';
import { billingLinesSql } from '@/server/repositories/reports-billing';
import { renderTenantMigration, TENANT_MIGRATIONS } from '@/server/tenancy/migrations';
import { createWorld, type World } from '../foundation/domain/fixtures';

describe('the client name on an approved bill (DB-09)', () => {
  let w: World;
  let auth: AuthContext;
  let contractId: string;
  const actor = () => ({ userId: w.userId, source: 'Web' });
  const now = new Date('2026-11-10T15:00:00.000Z');

  beforeEach(async () => {
    w = await createWorld();
    const scope = { warehouseIds: [w.warehouseId], clientIds: 'all' as const };
    auth = {
      scope,
      viewScope: scope,
      permissions: new Set<string>(),
      restrictions: [],
      user: { id: w.userId },
      context: { warehouseId: null, clientId: null },
    } as unknown as AuthContext;
    contractId = (
      await createContract(
        w.db,
        auth,
        actor(),
        contractSchema.parse({
          name: 'Monthly',
          clientId: w.clientId,
          warehouseId: w.warehouseId,
          calcStartDate: '2026-08-01',
          frequency: 'Monthly',
        }),
      )
    ).id;
    await createFee(
      w.db,
      auth,
      actor(),
      contractId,
      feeSchema.parse({
        ...FEE_DEFAULTS,
        name: 'Account',
        operationType: 'Recurring',
        feeBy: 'Recurring',
        chargeBy: 'Recurring',
        tiers: [{ fromQty: 1, toQty: null, rate: 50 }],
      }),
    );
  });
  afterEach(() => w.close());

  const bill = async (start: string, end: string) => {
    const run = await calculateContracts(
      w.db,
      auth,
      actor(),
      { ids: [contractId], mode: 'custom', start, end },
      now,
    );
    expect(run.failed).toEqual([]);
    return run.reports[0]!.reportId;
  };
  const rename = (name: string) =>
    w.db.update(schema.clients).set({ name }).where(eq(schema.clients.id, w.clientId));
  const nameOn = async (id: string) => (await getReport(w.db, auth, id)).clientName;
  const move = async (id: string, billStatus: 'Draft' | 'Approved', billNumber?: string) => {
    const row = await getReport(w.db, auth, id);
    await updateReportInfo(w.db, auth, actor(), id, {
      billNumber: billNumber ?? row.billNumber,
      billStatus,
      version: row.version,
    });
  };

  it('keeps the name after a rename on every reader, while a draft follows the client', async () => {
    const approved = await bill('2026-08-01', '2026-08-31');
    const edited = await bill('2026-09-01', '2026-09-30');
    const draft = await bill('2026-10-01', '2026-10-31');
    expect((await approveReports(w.db, auth, actor(), [approved], { now })).succeeded).toEqual([approved]);
    await move(edited, 'Approved');
    await rename('Acme Holdings');

    expect(await nameOn(approved)).toBe('ACME Inc');
    expect(await nameOn(edited)).toBe('ACME Inc');
    expect(await nameOn(draft)).toBe('Acme Holdings');
    const listed = await listReports(w.db, auth, EMPTY_GRID_QUERY);
    expect(new Map(listed.rows.map((row) => [row.id, row.clientName]))).toEqual(
      new Map([
        [approved, 'ACME Inc'],
        [edited, 'ACME Inc'],
        [draft, 'Acme Holdings'],
      ]),
    );
    const lines = await dbAll<{ billId: string; client: string }>(w.db, billingLinesSql(auth));
    expect(new Set(lines.map((line) => `${line.billId} ${line.client}`))).toEqual(
      new Set([`${approved} ACME Inc`, `${edited} ACME Inc`, `${draft} Acme Holdings`]),
    );

    // A new bill number or a cancel leaves the name alone.
    await move(edited, 'Approved', 'RENUMBERED-1');
    await cancelReports(w.db, auth, actor(), [approved]);
    expect(await nameOn(edited)).toBe('ACME Inc');
    expect(await nameOn(approved)).toBe('ACME Inc');
  });

  it('follows the client again back in Draft, and takes the name of the day it is approved again', async () => {
    const id = await bill('2026-08-01', '2026-08-31');
    await approveReports(w.db, auth, actor(), [id], { now });
    await rename('Acme Two');
    expect(await nameOn(id)).toBe('ACME Inc');
    await move(id, 'Draft');
    expect(await nameOn(id)).toBe('Acme Two');
    await approveReports(w.db, auth, actor(), [id], { now });
    await rename('Acme Three');
    expect(await nameOn(id)).toBe('Acme Two');
  });

  it('gives bills approved before the change the name they show today, once', async () => {
    const approved = await bill('2026-08-01', '2026-08-31');
    const draft = await bill('2026-09-01', '2026-09-30');
    await approveReports(w.db, auth, actor(), [approved], { now });
    await w.db.update(schema.billingReports).set({ clientName: null });
    const [{ schema: name }] = (await dbAll<{ schema: string }>(
      w.db,
      sql`SELECT n.nspname AS schema FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.oid = 'billing_reports'::regclass`,
    )) as [{ schema: string }];
    const migration = TENANT_MIGRATIONS.find((one) => one.name === '0026_bill_client_name')!;
    const run = async () => {
      for (const statement of renderTenantMigration(migration, name)) await dbRun(w.db, sql.raw(statement));
    };
    const stored = async () =>
      new Map(
        (await w.db.select().from(schema.billingReports)).map((row) => [row.id, row.clientName] as const),
      );
    await run();
    const first = new Map([
      [approved, 'ACME Inc'],
      [draft, null],
    ]);
    expect(await stored()).toEqual(first);
    await rename('Acme Later');
    await run();
    expect(await stored()).toEqual(first);
  });
});
