/**
 * Undoing a saved job file puts back the links it replaced. Putting back a job's old Projects link
 * changes a link the same way an unlink does, so it needs Projects at full access (CR-4, F-127,
 * L1 of the #290 review): at view only or locked the whole undo is refused and nothing changes. An
 * undo that leaves the Projects link as it is checks nothing. A link counts as changed when its
 * project or its "Count its time" differs (L1a of the follow-up review). Skipped when no database
 * answers.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { parseCsv } from '@/lib/csv/parse';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';
import {
  appendImportRows,
  checkImportBatch,
  commitImportBatch,
  createImportBatch,
  undoImportBatch,
} from './imports';
import { addJobLink, removeJobLink } from './jobs';
import { createClient, createJob } from './test-exports';

const ready = await databaseReady();
process.env.PULSE_IMPORT_UPLOADS_PER_HOUR = '1000';

const REFUSED = /^KitStak Projects is not active on your plan right now, so its links cannot be changed\.$/;

describe.skipIf(!ready)(
  'F-127: undoing a job file needs Projects at full access to put back a Projects link',
  () => {
    let org: TestOrg;
    let owner: DomainContext;
    let clientCode: string;
    let linkedJob: { id: string; number: string };
    let pricedJob: { id: string; number: string };
    let linkBatch: string;
    let priceBatch: string;
    let timedJob: { id: string; number: string };
    let timedBatch: string;

    /** Uploads, checks and saves a job file with one row for this job. */
    async function save(number: string, columns: Record<string, string>): Promise<string> {
      const extra = Object.keys(columns);
      const csv = [
        ['job_number', 'name', 'client_code', ...extra].join(','),
        [number, 'Undo sibling job', clientCode, ...extra.map((key) => columns[key])].join(','),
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
      const checked = await checkImportBatch(owner, start.batch.id, { options: { mode: 'all_or_nothing' } });
      expect(checked.counts).toMatchObject({ update: 1, error: 0 });
      await commitImportBatch(owner, start.batch.id);
      return start.batch.id;
    }

    async function projectLinks(jobId: string): Promise<string[]> {
      const found = await org.query<{ target_id: string }>(
        `select target_id from pulse.job_links where org_id = $1 and job_id = $2 and target_type = 'pm_project' order by target_id`,
        [org.orgId, jobId],
      );
      return found.map((link) => link.target_id);
    }

    /** The job's Projects links with their "Count its time". */
    async function timedLinks(jobId: string): Promise<{ target_id: string; imports_time: boolean }[]> {
      return org.query<{ target_id: string; imports_time: boolean }>(
        `select target_id, imports_time from pulse.job_links where org_id = $1 and job_id = $2 and target_type = 'pm_project'`,
        [org.orgId, jobId],
      );
    }

    async function batchStatus(batchId: string): Promise<string> {
      const [batch] = await org.query<{ status: string }>(
        `select status from pulse.import_batches where org_id = $1 and id = $2`,
        [org.orgId, batchId],
      );
      return batch!.status;
    }

    async function unitPrice(jobId: string): Promise<number> {
      const [job] = await org.query<{ unit_price: string }>(
        `select unit_price::text from pulse.jobs where org_id = $1 and id = $2`,
        [org.orgId, jobId],
      );
      return Number(job!.unit_price);
    }

    beforeAll(async () => {
      org = await createTestOrg('pulse-import-undo-link-sibling');
      owner = await org.member('owner', 'Import Undo Sibling Owner');
      // Pulse and CRM active, Projects a trial that ended (view only).
      await org.query(
        `insert into core.entitlements (org_id, module, status, source, current_period_end)
       values ($1, 'pulse', 'active', 'manual', null), ($1, 'crm', 'active', 'manual', null),
              ($1, 'projects', 'trialing', 'trial', now() - interval '2 days')`,
        [org.orgId],
      );
      // Made and imported while every app is open (the test default), as if Projects were full then.
      const client = await createClient(owner, { name: 'Undo Sibling Client' });
      clientCode = client.code;
      linkedJob = await createJob(owner, {
        name: 'Undo sibling job',
        clientId: client.id,
        status: 'active',
        links: [{ targetType: 'pm_project', targetId: 'PRJ-OLD', title: 'Old project' }],
      });
      pricedJob = await createJob(owner, {
        name: 'Undo sibling job',
        clientId: client.id,
        status: 'active',
        unitPrice: '2.0000',
        links: [{ targetType: 'pm_project', targetId: 'PRJ-KEEP', title: 'Kept project' }],
      });
      linkBatch = await save(linkedJob.number, { project_key: 'PRJ-NEW' });
      priceBatch = await save(pricedJob.number, { unit_price: '5.0000' });
      expect(await projectLinks(linkedJob.id)).toEqual(['PRJ-NEW']);
      expect(await unitPrice(pricedJob.id)).toBe(5);
      // L1a: the file moves the job from PRJ-T1 (Count its time on) to PRJ-T2, then someone puts
      // PRJ-T1 back by hand with Count its time off. The undo would turn it on again.
      timedJob = await createJob(owner, { name: 'Undo sibling job', clientId: client.id, status: 'active' });
      await addJobLink(owner, timedJob.id, {
        targetType: 'pm_project',
        targetId: 'PRJ-T1',
        importsTime: true,
        title: 'Timed project',
      });
      timedBatch = await save(timedJob.number, { project_key: 'PRJ-T2' });
      const [moved] = await org.query<{ id: string }>(
        `select id from pulse.job_links where org_id = $1 and job_id = $2 and target_type = 'pm_project'`,
        [org.orgId, timedJob.id],
      );
      await removeJobLink(owner, moved!.id);
      await addJobLink(owner, timedJob.id, {
        targetType: 'pm_project',
        targetId: 'PRJ-T1',
        importsTime: false,
        title: 'Timed project',
      });
      expect(await timedLinks(timedJob.id)).toEqual([{ target_id: 'PRJ-T1', imports_time: false }]);
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
    }, 60_000);

    afterAll(async () => {
      vi.unstubAllEnvs();
      await org?.destroy();
    });

    it('refuses the whole undo while Projects is view only, and nothing changes', async () => {
      await expect(undoImportBatch(owner, linkBatch)).rejects.toThrow(REFUSED);
      expect(await projectLinks(linkedJob.id)).toEqual(['PRJ-NEW']);
      expect(await batchStatus(linkBatch)).toBe('committed');
    });

    it('refuses an undo that would only turn Count its time back on', async () => {
      await expect(undoImportBatch(owner, timedBatch)).rejects.toThrow(REFUSED);
      expect(await timedLinks(timedJob.id)).toEqual([{ target_id: 'PRJ-T1', imports_time: false }]);
      expect(await batchStatus(timedBatch)).toBe('committed');
    });

    it('still undoes a file that left the Projects link as it was', async () => {
      const undone = await undoImportBatch(owner, priceBatch);
      expect(undone.status).toBe('undone');
      expect(await unitPrice(pricedJob.id)).toBe(2);
      expect(await projectLinks(pricedJob.id)).toEqual(['PRJ-KEEP']);
    });

    it('refuses it while Projects is locked too', async () => {
      await org.query(`delete from core.entitlements where org_id = $1 and module = 'projects'`, [org.orgId]);
      await expect(undoImportBatch(owner, linkBatch)).rejects.toThrow(REFUSED);
      expect(await projectLinks(linkedJob.id)).toEqual(['PRJ-NEW']);
      expect(await batchStatus(linkBatch)).toBe('committed');
    });

    it('undoes it and puts the old project back once Projects is active', async () => {
      await org.query(
        `insert into core.entitlements (org_id, module, status, source, current_period_end)
       values ($1, 'projects', 'active', 'manual', null)`,
        [org.orgId],
      );
      const undone = await undoImportBatch(owner, linkBatch);
      expect(undone.status).toBe('undone');
      expect(await projectLinks(linkedJob.id)).toEqual(['PRJ-OLD']);
      const timed = await undoImportBatch(owner, timedBatch);
      expect(timed.status).toBe('undone');
      expect(await timedLinks(timedJob.id)).toEqual([{ target_id: 'PRJ-T1', imports_time: true }]);
    });
  },
);
