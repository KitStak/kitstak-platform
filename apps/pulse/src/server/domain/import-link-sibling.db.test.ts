/**
 * A job file that updates a job writes its links the way the link dialog does (CR-4, F-127): a new
 * link needs full access to the sibling app. The check marks a row with a new link to a view only
 * or locked app as a bad row, with the same words the save refuses with, so "Skip bad rows" saves
 * the rest of the file and the job keeps the link it had. Skipped when no database answers.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { parseCsv } from '@/lib/csv/parse';
import { createCrmBoard } from '@/test/crm-records';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';
import {
  appendImportRows,
  checkImportBatch,
  commitImportBatch,
  createImportBatch,
  importErrorReport,
  listImportRows,
} from './imports';
import { createClient, createJob } from './test-exports';

const ready = await databaseReady();
process.env.PULSE_IMPORT_UPLOADS_PER_HOUR = '1000';

// Deals of the CRM: a link needs a record that is there (F-173).
const DEAL_OLD = randomUUID();
const DEAL_NEW = randomUUID();

const WMS_REFUSED = /KitStak WMS is not active on your plan right now, so nothing new can be linked to it/;
const NOTHING_SAVED = /1 row has a problem, so nothing was saved/;

describe.skipIf(!ready)('F-127: a job file that updates a job needs full access for new links', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let jobId: string;
  let jobNumber: string;
  let otherId: string;
  let otherNumber: string;
  let clientCode: string;

  /** Uploads and checks a job file: one row per job, each with these extra columns. */
  async function upload(
    rows: { number: string; columns: Record<string, string> }[],
    mode: 'all_or_nothing' | 'skip_bad_rows' = 'all_or_nothing',
  ) {
    const extra = Object.keys(rows[0]!.columns);
    const csv = [
      ['job_number', 'name', 'client_code', ...extra].join(','),
      ...rows.map((row) =>
        [row.number, 'Import sibling job', clientCode, ...extra.map((key) => row.columns[key] ?? '')].join(
          ',',
        ),
      ),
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
    const checked = await checkImportBatch(owner, start.batch.id, { options: { mode } });
    return { batchId: start.batch.id, checked };
  }

  /** A file that updates the main job and passes the check, saved. */
  async function saveJob(columns: Record<string, string>): Promise<void> {
    const { batchId, checked } = await upload([{ number: jobNumber, columns }]);
    expect(checked.counts).toMatchObject({ update: 1, error: 0 });
    await commitImportBatch(owner, batchId);
  }

  /** The errors the check left on the one bad row of a batch. */
  async function rowErrors(batchId: string): Promise<{ column: string | null; text: string }[]> {
    const page = await listImportRows(owner, batchId, { action: 'error' });
    expect(page.rows).toHaveLength(1);
    return page.rows[0]!.messages.filter((message) => message.level === 'error').map(({ column, text }) => ({
      column,
      text,
    }));
  }

  async function links(id = jobId): Promise<{ target_type: string; target_id: string }[]> {
    return org.query<{ target_type: string; target_id: string }>(
      `select target_type, target_id from pulse.job_links where org_id = $1 and job_id = $2 order by target_type`,
      [org.orgId, id],
    );
  }

  async function unitPrice(id: string): Promise<number> {
    const [job] = await org.query<{ unit_price: string }>(
      `select unit_price::text from pulse.jobs where org_id = $1 and id = $2`,
      [org.orgId, id],
    );
    return Number(job!.unit_price);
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
    const board = await createCrmBoard(org, 'deals');
    await board.item('Old deal', {}, DEAL_OLD);
    await board.item('New deal', {}, DEAL_NEW);
    // Made while every app is open (the test default), so the job has a deal and a work order.
    const client = await createClient(owner, { name: 'Import Sibling Client' });
    const job = await createJob(owner, {
      name: 'Import sibling job',
      clientId: client.id,
      status: 'active',
      links: [
        { targetType: 'crm_deal', targetId: DEAL_OLD, title: 'Old deal' },
        { targetType: 'wms_work_order', targetId: 'WO-OLD', title: 'Old work order' },
      ],
    });
    const other = await createJob(owner, {
      name: 'Import sibling job',
      clientId: client.id,
      status: 'active',
    });
    jobId = job.id;
    jobNumber = job.number;
    otherId = other.id;
    otherNumber = other.number;
    clientCode = client.code;
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await org?.destroy();
  });

  it('marks a new work order from a view only WMS as a bad row, and the save keeps the old one', async () => {
    const { batchId, checked } = await upload([{ number: jobNumber, columns: { wms_work_order: 'WO-NEW' } }]);
    expect(checked.counts).toMatchObject({ update: 0, error: 1 });
    const errors = await rowErrors(batchId);
    expect(errors).toHaveLength(1);
    expect(errors[0]!.column).toBe('wms_work_order');
    expect(errors[0]!.text).toMatch(WMS_REFUSED);
    await expect(commitImportBatch(owner, batchId)).rejects.toThrow(NOTHING_SAVED);
    expect(await links()).toEqual([
      { target_type: 'crm_deal', target_id: DEAL_OLD },
      { target_type: 'wms_work_order', target_id: 'WO-OLD' },
    ]);
  });

  it('saves a price change when the file sends back the work order the job already has', async () => {
    await saveJob({ wms_work_order: 'WO-OLD', unit_price: '3.2500' });
    expect(await unitPrice(jobId)).toBe(3.25);
    expect((await links()).filter((link) => link.target_type === 'wms_work_order')).toEqual([
      { target_type: 'wms_work_order', target_id: 'WO-OLD' },
    ]);
  });

  it('saves a price change when the work order cell is blank, and keeps the work order', async () => {
    await saveJob({ wms_work_order: '', unit_price: '3.5000' });
    expect(await unitPrice(jobId)).toBe(3.5);
    expect((await links()).filter((link) => link.target_type === 'wms_work_order')).toEqual([
      { target_type: 'wms_work_order', target_id: 'WO-OLD' },
    ]);
  });

  it('marks a project from Projects as a bad row when the plan does not have it', async () => {
    const { batchId, checked } = await upload([{ number: jobNumber, columns: { project_key: 'PRJ-1' } }]);
    expect(checked.counts).toMatchObject({ update: 0, error: 1 });
    const errors = await rowErrors(batchId);
    expect(errors.map((error) => error.column)).toEqual(['project_key']);
    expect(errors[0]!.text).toMatch(/KitStak Projects is not active on your plan right now/);
    await expect(commitImportBatch(owner, batchId)).rejects.toThrow(NOTHING_SAVED);
    expect((await links()).map((link) => link.target_type)).toEqual(['crm_deal', 'wms_work_order']);
  });

  it('marks the whole row bad when one of its apps is view only, so an allowed link is not swapped either', async () => {
    const { batchId, checked } = await upload([
      { number: jobNumber, columns: { crm_deal_id: DEAL_NEW, wms_work_order: 'WO-NEW' } },
    ]);
    expect(checked.counts).toMatchObject({ update: 0, error: 1 });
    expect((await rowErrors(batchId)).map((error) => error.column)).toEqual(['wms_work_order']);
    await expect(commitImportBatch(owner, batchId)).rejects.toThrow(NOTHING_SAVED);
    expect(await links()).toEqual([
      { target_type: 'crm_deal', target_id: DEAL_OLD },
      { target_type: 'wms_work_order', target_id: 'WO-OLD' },
    ]);
  });

  it('with Skip bad rows, saves the good row and reports the row with a view only WMS link', async () => {
    const { batchId, checked } = await upload(
      [
        { number: otherNumber, columns: { unit_price: '4.0000', wms_work_order: '' } },
        { number: jobNumber, columns: { unit_price: '9.0000', wms_work_order: 'WO-NEW' } },
      ],
      'skip_bad_rows',
    );
    expect(checked.counts).toMatchObject({ update: 1, error: 1 });
    await commitImportBatch(owner, batchId);
    expect(await unitPrice(otherId)).toBe(4);
    expect(await unitPrice(jobId)).toBe(3.5);
    expect(await links(otherId)).toEqual([]);
    expect(await links()).toEqual([
      { target_type: 'crm_deal', target_id: DEAL_OLD },
      { target_type: 'wms_work_order', target_id: 'WO-OLD' },
    ]);
    const report = await importErrorReport(owner, batchId);
    expect(report.rows).toBe(1);
    expect(report.csv).toContain(jobNumber);
    expect(report.csv).not.toContain(otherNumber);
    expect(report.csv).toMatch(/wms_work_order: KitStak WMS is not active on your plan right now/);
  });

  it('replaces a deal from a CRM the plan has in full', async () => {
    await saveJob({ crm_deal_id: DEAL_NEW });
    expect(await links()).toEqual([
      { target_type: 'crm_deal', target_id: DEAL_NEW },
      { target_type: 'wms_work_order', target_id: 'WO-OLD' },
    ]);
  });
});
