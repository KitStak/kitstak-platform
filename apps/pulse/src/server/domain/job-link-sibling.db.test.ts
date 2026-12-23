/**
 * A new link on a job is a write into the sibling app (CR-4, F-127): it needs full access to that
 * app, whatever the link dialog offered. A view only or locked app keeps the links it has and
 * takes no new ones, by hand or on a new job. Skipped when no database answers.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createCrmBoard } from '@/test/crm-records';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from './_shared';
import { addJobLink, createClient, createJob } from './test-exports';

const ready = await databaseReady();

describe.skipIf(!ready)('F-127: new job links need full access to the app', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let clientId: string;
  let jobId: string;

  beforeAll(async () => {
    org = await createTestOrg('pulse-link-sibling');
    owner = await org.member('owner', 'Sibling Owner');
    // Pulse and CRM active, the WMS a trial that ended (view only), Projects never bought.
    await org.query(
      `insert into core.entitlements (org_id, module, status, source, current_period_end)
       values ($1, 'pulse', 'active', 'manual', null), ($1, 'crm', 'active', 'manual', null),
              ($1, 'wms', 'trialing', 'trial', now() - interval '2 days')`,
      [org.orgId],
    );
    const client = await createClient(owner, { name: 'Sibling Client' });
    clientId = client.id;
    const job = await createJob(owner, { name: 'Sibling job', clientId, status: 'active' });
    jobId = job.id;
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await org?.destroy();
  });

  it('links a record in an app the plan has in full', async () => {
    const links = await addJobLink(owner, jobId, {
      targetType: 'crm_deal',
      targetId: await (await createCrmBoard(org, 'deals')).item('Sibling deal'),
      title: 'Sibling deal',
    });
    expect(links.map((link) => link.targetType)).toEqual(['crm_deal']);
  });

  it('refuses a link to a view only app', async () => {
    await expect(
      addJobLink(owner, jobId, { targetType: 'wms_work_order', targetId: 'wo-9', title: 'WO9' }),
    ).rejects.toThrow(/KitStak WMS is not active on your plan right now/);
  });

  it('refuses a link to an app the plan does not have', async () => {
    await expect(
      addJobLink(owner, jobId, {
        targetType: 'pm_project',
        targetId: '00000000-0000-4000-8000-0000000000f2',
        title: 'Project',
      }),
    ).rejects.toThrow(/KitStak Projects is not active on your plan right now/);
  });

  it('refuses a new job that carries such a link, and makes no job', async () => {
    await expect(
      createJob(owner, {
        name: 'Refused job',
        clientId,
        links: [{ targetType: 'wms_work_order', targetId: 'wo-10', title: 'WO10' }],
      }),
    ).rejects.toThrow(/not active on your plan/);
    const rows = await org.query<{ n: number }>(
      `select count(*)::int as n from pulse.jobs where org_id = $1 and name = 'Refused job'`,
      [org.orgId],
    );
    expect(rows[0]!.n).toBe(0);
  });

  it('keeps the links a job already has', async () => {
    const rows = await org.query<{ target_type: string }>(
      `select target_type from pulse.job_links where org_id = $1 and job_id = $2`,
      [org.orgId, jobId],
    );
    expect(rows.map((row) => row.target_type)).toEqual(['crm_deal']);
  });
});
