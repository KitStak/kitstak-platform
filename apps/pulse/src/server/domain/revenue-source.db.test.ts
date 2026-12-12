/**
 * One revenue source per job (SPEC 4.8, fix F-08): a job earns from its own price, or from its
 * warehouse client's bill. Runs on a throwaway organization; skipped when no database answers.
 *
 *  - Only a warehouse client's job can earn from the warehouse bill, and the job gets a link to it.
 *  - A warehouse client has one such job, so its bill is never counted twice.
 *  - Switching the source restamps open months only: a closed month keeps what it showed.
 *  - A bill job needs no price of its own, and its own price never earns.
 *  - Leaving the bill removes its bill rows in open months and gives the billed rows back to the client.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';
import {
  closePeriod,
  createClient,
  createJob,
  getJob,
  listProduction,
  removeJobLink,
  saveProductionEntry,
  setJobStatus,
  updateJob,
} from './test-exports';

// This file tests the bill itself, not which client is a warehouse client (warehouse-client.db.test.ts
// does): the warehouse has every shared customer as a client.
vi.mock('@/server/integrations/wms', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/integrations/wms')>()),
  warehouseClientIds: async (_ctx: unknown, ids: readonly string[]) => new Set(ids),
}));

const ready = await databaseReady();

describe.skipIf(!ready)('revenue source of a job', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let customerId: string;
  let warehouseClientId: string;
  let plainClientId: string;

  beforeAll(async () => {
    org = await createTestOrg('pulse-revsource');
    owner = await org.member('owner', 'Rita Revenue');
    customerId = randomUUID();
    await org.query(
      `insert into core.customers (id, org_id, code, name) values ($1, $2, 'BILLC', 'Bill Client')`,
      [customerId, org.orgId],
    );
    warehouseClientId = (await createClient(owner, { name: 'Bill Client', coreCustomerId: customerId })).id;
    plainClientId = (await createClient(owner, { name: 'Plain Client' })).id;
  }, 60_000);
  afterAll(async () => {
    await org?.destroy();
  });

  const stamps = async (jobId: string) =>
    (await listProduction(owner, { jobId }))
      .map((entry) => [entry.workDate, entry.baseRevenueCents] as const)
      .sort((a, b) => a[0].localeCompare(b[0]));
  const links = (jobId: string) =>
    org.query<{ id: string; target_type: string; target_id: string }>(
      `select id, target_type, target_id from pulse.job_links where job_id = $1 order by target_type`,
      [jobId],
    );
  const needs = async (jobId: string) =>
    (
      await org.query<{ no_price: boolean }>(
        `select (needs->>'noPrice')::boolean as no_price from pulse.job_stats where job_id = $1`,
        [jobId],
      )
    )[0]?.no_price;

  it('refuses the warehouse bill for a client that is not in the warehouse', async () => {
    await expect(
      createJob(owner, { name: 'No bill here', clientId: plainClientId, revenueSource: 'wms_bill' }),
    ).rejects.toMatchObject({
      code: 'VALIDATION',
      message: expect.stringContaining('Only a warehouse client has a warehouse bill'),
      fields: { revenueSource: expect.any(String) },
    });
    const job = await createJob(owner, { name: 'Plain job', clientId: plainClientId, unitPrice: '1.0000' });
    expect(job.revenueSource).toBe('pulse');
    await expect(updateJob(owner, job.id, { revenueSource: 'wms_bill' })).rejects.toMatchObject({
      code: 'VALIDATION',
    });
  });

  it('switches open months only, links the client, and allows one bill job per warehouse client', async () => {
    const job = await createJob(owner, {
      name: 'Storage and picks',
      clientId: warehouseClientId,
      status: 'active',
      plannedUnits: '1000',
      unitPrice: '2.0000',
      startDate: '2026-02-02',
    });
    expect(job.revenueSource).toBe('pulse');
    await saveProductionEntry(owner, { jobId: job.id, workDate: '2026-02-10', unitsGood: '100' });
    await saveProductionEntry(owner, { jobId: job.id, workDate: '2026-04-10', unitsGood: '50' });
    expect(await stamps(job.id)).toEqual([
      ['2026-02-10', 20000],
      ['2026-04-10', 10000],
    ]);
    await closePeriod(owner, '2026-02');

    const switched = await updateJob(owner, job.id, { revenueSource: 'wms_bill' });
    expect(switched.revenueSource).toBe('wms_bill');
    // February is closed and keeps its $200.00; April earns nothing from the job's own price.
    expect(await stamps(job.id)).toEqual([
      ['2026-02-10', 20000],
      ['2026-04-10', 0],
    ]);
    expect((await links(job.id)).map((link) => [link.target_type, link.target_id])).toEqual([
      ['wms_client', customerId],
    ]);
    expect(await needs(job.id)).toBe(false);

    // The link that ties the job to its bill cannot be removed while the job earns from it.
    const [link] = await links(job.id);
    await expect(removeJobLink(owner, link!.id)).rejects.toMatchObject({ code: 'CONFLICT' });
    // Nor can the client change under it.
    await expect(updateJob(owner, job.id, { clientId: plainClientId })).rejects.toMatchObject({
      code: 'CONFLICT',
    });

    // A second job for the same warehouse client cannot earn from the same bill.
    await expect(
      createJob(owner, { name: 'Second bill job', clientId: warehouseClientId, revenueSource: 'wms_bill' }),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      message: expect.stringContaining(
        `${job.number} already takes its revenue from Bill Client's warehouse bill`,
      ),
    });
    const other = await createJob(owner, {
      name: 'Kit build',
      clientId: warehouseClientId,
      unitPrice: '1.0000',
    });
    await expect(updateJob(owner, other.id, { revenueSource: 'wms_bill' })).rejects.toMatchObject({
      code: 'CONFLICT',
    });

    // Back to the job's price: open months earn again, the closed month still shows what it did.
    const back = await updateJob(owner, job.id, { revenueSource: 'pulse' });
    expect(back.revenueSource).toBe('pulse');
    expect(await stamps(job.id)).toEqual([
      ['2026-02-10', 20000],
      ['2026-04-10', 10000],
    ]);
    // Now the other job may take the bill.
    expect((await updateJob(owner, other.id, { revenueSource: 'wms_bill' })).revenueSource).toBe('wms_bill');
  });

  it('a fixed price earns nothing on a bill job, and its true up goes', async () => {
    const customer = randomUUID();
    await org.query(
      `insert into core.customers (id, org_id, code, name) values ($1, $2, 'FIXC', 'Fixed Client')`,
      [customer, org.orgId],
    );
    const clientId = (await createClient(owner, { name: 'Fixed Client', coreCustomerId: customer })).id;
    const job = await createJob(owner, {
      name: 'Fixed fee',
      clientId,
      status: 'active',
      pricingModel: 'fixed',
      fixedPriceCents: 100000,
      plannedUnits: '100',
      startDate: '2026-06-01',
    });
    await saveProductionEntry(owner, { jobId: job.id, workDate: '2026-06-10', unitsGood: '40' });
    await setJobStatus(owner, job.id, 'completed', { completedDate: '2026-06-12' });
    const trueUps = () =>
      org.query(
        `select 1 from pulse.revenue_entries where job_id = $1 and kind = 'fixed_true_up' and deleted_at is null`,
        [job.id],
      );
    expect(await trueUps()).toHaveLength(1);
    expect((await getJob(owner, job.id)).stats.revenueCents).toBe(100000);

    const bill = await updateJob(owner, job.id, { revenueSource: 'wms_bill' });
    expect(await trueUps()).toHaveLength(0);
    expect(await stamps(job.id)).toEqual([['2026-06-10', 0]]);
    expect(bill.stats.revenueCents).toBe(0);
    expect(await needs(job.id)).toBe(false);
  });

  it('leaving the bill removes its bill rows in open months and gives billed rows back to the client', async () => {
    const customer = randomUUID();
    await org.query(
      `insert into core.customers (id, org_id, code, name) values ($1, $2, 'LEAVEC', 'Leaving Client')`,
      [customer, org.orgId],
    );
    const clientId = (await createClient(owner, { name: 'Leaving Client', coreCustomerId: customer })).id;
    const job = await createJob(owner, {
      name: 'Leaving bill',
      clientId,
      status: 'active',
      revenueSource: 'wms_bill',
      startDate: '2026-02-01',
    });
    expect(job.revenueSource).toBe('wms_bill');
    const [{ site_id: siteId } = { site_id: '' }] = await org.query<{ site_id: string }>(
      `select site_id from pulse.jobs where id = $1`,
      [job.id],
    );
    const insert = (date: string, kind: string, ref: string, cents: number) =>
      org.query(
        `insert into pulse.revenue_entries (org_id, site_id, job_id, client_id, revenue_date, kind, amount_cents, approved, source, source_ref)
         values ($1, $2, $3, $4, $5, $6, $7, true, 'wms', $8)`,
        [org.orgId, siteId, job.id, clientId, date, kind, cents, ref],
      );
    // Written while January 2026 was still open (the test database closes nothing before it).
    await insert('2026-01-31', 'fee', 'wms:billrev:report-jan:storage', 5000);
    await insert('2026-01-31', 'invoice', 'wms:bill:report-jan:storage', 5000);
    await insert('2026-05-31', 'fee', 'wms:billrev:report-may:storage', 7000);
    await insert('2026-05-31', 'invoice', 'wms:bill:report-may:storage', 7000);
    await closePeriod(owner, '2026-01');

    await updateJob(owner, job.id, { revenueSource: 'pulse' });
    const rowsNow = await org.query<{ ref: string; job_id: string | null; deleted: boolean }>(
      `select source_ref as ref, job_id, (deleted_at is not null) as deleted from pulse.revenue_entries where client_id = $1 order by source_ref`,
      [clientId],
    );
    expect(rowsNow).toEqual([
      { ref: 'wms:bill:report-jan:storage', job_id: job.id, deleted: false },
      { ref: 'wms:bill:report-may:storage', job_id: null, deleted: false },
      { ref: 'wms:billrev:report-jan:storage', job_id: job.id, deleted: false },
      { ref: 'wms:billrev:report-may:storage', job_id: job.id, deleted: true },
    ]);
  });
});
