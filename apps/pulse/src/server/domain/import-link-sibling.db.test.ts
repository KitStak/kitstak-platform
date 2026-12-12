/**
 * A job file that updates a job writes its links the way the link dialog does (CR-4, F-127): a new
 * link needs full access to the sibling app. A view only or locked app is refused with the same
 * words, and the job keeps the link it had. Skipped when no database answers.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { parseCsv } from '@/lib/csv/parse';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';
import { appendImportRows, checkImportBatch, commitImportBatch, createImportBatch } from './imports';
import { createClient, createJob } from './test-exports';

const ready = await databaseReady();
process.env.PULSE_IMPORT_UPLOADS_PER_HOUR = '1000';

describe.skipIf(!ready)('F-127: a job file that updates a job needs full access for new links', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let jobId: string;
  let jobNumber: string;
  let clientCode: string;

  /** Uploads and checks a job file with these extra columns for the job, then saves it. */
  async function importJobs(columns: Record<string, string>): Promise<void> {
    const csv = [
      ['job_number', 'name', 'client_code', ...Object.keys(columns)].join(','),
      [jobNumber, 'Import sibling job', clientCode, ...Object.values(columns)].join(','),
    ].join('\n');
    const parsed = parseCsv(csv);
    const start = await createImportBatch(owner, {
      stream: 'jobs',
      fileName: 'jobs.csv',
      fileSize: csv.length,
      headers: parsed.headers,
      delimiter: parsed.delimiter,
    });
    await appendImportRows(
      owner,
      start.batch.id,
      parsed.rows.map((cells, index) => ({ n: parsed.rowNumbers[index] as number, cells })),
      { done: true },
    );
    const checked = await checkImportBatch(owner, start.batch.id, {});
    expect(checked.counts).toMatchObject({ update: 1, error: 0 });
    await commitImportBatch(owner, start.batch.id);
  }

  async function links(): Promise<{ target_type: string; target_id: string }[]> {
    return org.query<{ target_type: string; target_id: string }>(
      `select target_type, target_id from pulse.job_links where org_id = $1 and job_id = $2 order by target_type`,
      [org.orgId, jobId],
    );
  }

  beforeAll(async () => {
    org = await createTestOrg('pulse-import-link-sibling');
    owner = await org.member('owner', 'Import Sibling Owner');
    // Pulse and CRM active, the WMS a trial that ended (view only), Projects never bought (locked).
    await org.query(
      `insert into core.entitlements (org_id, module, status, source, current_period_end)
       values ($1, 'pulse', 'active', 'manual', null), ($1, 'crm', 'active', 'manual', null),
              ($1, 'wms', 'trialing', 'trial', now() - interval '2 days')`,
      [org.orgId],
    );
    // Made while every app is open (the test default), so the job has a deal and a work order.
    const client = await createClient(owner, { name: 'Import Sibling Client' });
    const job = await createJob(owner, {
      name: 'Import sibling job',
      clientId: client.id,
      status: 'active',
      links: [
        { targetType: 'crm_deal', targetId: 'DEAL-OLD', title: 'Old deal' },
        { targetType: 'wms_work_order', targetId: 'WO-OLD', title: 'Old work order' },
      ],
    });
    jobId = job.id;
    jobNumber = job.number;
    clientCode = client.code;
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await org?.destroy();
  });

  it('refuses a new work order from a view only WMS, and keeps the old one', async () => {
    await expect(importJobs({ wms_work_order: 'WO-NEW' })).rejects.toThrow(
      /KitStak WMS is not active on your plan right now, so nothing new can be linked to it/,
    );
    expect(await links()).toEqual([
      { target_type: 'crm_deal', target_id: 'DEAL-OLD' },
      { target_type: 'wms_work_order', target_id: 'WO-OLD' },
    ]);
  });

  it('saves a price change when the file sends back the work order the job already has', async () => {
    await importJobs({ wms_work_order: 'WO-OLD', unit_price: '3.2500' });
    const [job] = await org.query<{ unit_price: string }>(
      `select unit_price::text from pulse.jobs where org_id = $1 and id = $2`,
      [org.orgId, jobId],
    );
    expect(Number(job!.unit_price)).toBe(3.25);
    expect((await links()).filter((link) => link.target_type === 'wms_work_order')).toEqual([
      { target_type: 'wms_work_order', target_id: 'WO-OLD' },
    ]);
  });

  it('saves a price change when the work order cell is blank, and keeps the work order', async () => {
    await importJobs({ wms_work_order: '', unit_price: '3.5000' });
    const [job] = await org.query<{ unit_price: string }>(
      `select unit_price::text from pulse.jobs where org_id = $1 and id = $2`,
      [org.orgId, jobId],
    );
    expect(Number(job!.unit_price)).toBe(3.5);
    expect((await links()).filter((link) => link.target_type === 'wms_work_order')).toEqual([
      { target_type: 'wms_work_order', target_id: 'WO-OLD' },
    ]);
  });

  it('refuses a project from Projects when the plan does not have it', async () => {
    await expect(importJobs({ project_key: 'PRJ-1' })).rejects.toThrow(
      /KitStak Projects is not active on your plan right now/,
    );
    expect((await links()).map((link) => link.target_type)).toEqual(['crm_deal', 'wms_work_order']);
  });

  it('refuses the whole row when one of its apps is view only, so an allowed link is not swapped either', async () => {
    await expect(importJobs({ crm_deal_id: 'DEAL-NEW', wms_work_order: 'WO-NEW' })).rejects.toThrow(
      /KitStak WMS is not active on your plan right now/,
    );
    expect(await links()).toEqual([
      { target_type: 'crm_deal', target_id: 'DEAL-OLD' },
      { target_type: 'wms_work_order', target_id: 'WO-OLD' },
    ]);
  });

  it('replaces a deal from a CRM the plan has in full', async () => {
    await importJobs({ crm_deal_id: 'DEAL-NEW' });
    expect(await links()).toEqual([
      { target_type: 'crm_deal', target_id: 'DEAL-NEW' },
      { target_type: 'wms_work_order', target_id: 'WO-OLD' },
    ]);
  });
});
