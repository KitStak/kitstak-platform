/**
 * "Link a Pulse job" on a project (fix F-66), in a throwaway org.
 *
 * Before: the Profit strip said "Link a Pulse job to see what this work earns" but offered only
 * "Track profit for this project", and the job picker asked a path that was never served, so no
 * job could be linked and people made duplicate jobs. Now the picker lists open jobs (the
 * project's client first when Pulse has it), the link is a `related` edge from the project, and
 * the strip reads the linked job.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import type { DomainContext } from '@/server/domain/_shared';
import { canLinkPulseJob } from '@/features/integrations/pulse-profit-strip';
import { linkSource, pulseJobSearchParams } from '@/features/integrations/link-pulse-job-dialog';

const ready = await databaseReady(['pm.projects', 'core.record_links', 'pulse.jobs', 'pulse.job_stats']);

describe('the project link picker', () => {
  const target = { kind: 'project' as const, projectId: 'p-1', customerId: 'c-1' };

  it('links from the project and asks for its customer’s jobs', () => {
    expect(linkSource(target)).toEqual({ type: 'pm_project', id: 'p-1' });
    expect(pulseJobSearchParams('', 'related', target)).toEqual({
      q: '',
      purpose: 'related',
      customer: 'c-1',
    });
    expect(pulseJobSearchParams('glow', 'related', { ...target, customerId: null })).toEqual({
      q: 'glow',
      purpose: 'related',
    });
  });

  it('offers the control to people who may change the project, when Pulse answered', () => {
    expect(canLinkPulseJob({ available: true, projectId: 'p-1' }, true)).toBe(true);
    expect(canLinkPulseJob({ available: true, projectId: 'p-1' }, false)).toBe(false);
    expect(canLinkPulseJob({ available: false, projectId: null }, true)).toBe(false);
    expect(canLinkPulseJob(undefined, true)).toBe(false);
    // A view only Pulse shows its jobs read only: no linking (CR-4, F-127).
    expect(canLinkPulseJob({ available: true, projectId: 'p-1', readOnly: true }, true)).toBe(false);
  });
});

describe.skipIf(!ready)('linking a Pulse job to a project', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let project: { id: string; name: string; crmCustomerId: string | null };
  let glowJob: string;
  let pulse: typeof import('./pulse-profit');
  let links: typeof import('@/server/domain/programs');

  beforeAll(async () => {
    pulse = await import('./pulse-profit');
    links = await import('@/server/domain/programs');
    const { createProject } = await import('@/server/domain/projects');
    org = await createTestOrg('pulse-link-project');
    owner = await org.member('owner', 'Link Owner');
    const [customer] = await org.query<{ id: string }>(
      `insert into core.customers (org_id, code, name) values ($1, 'GLOW', 'The Glow Co.') returning id::text as id`,
      [org.orgId],
    );
    const made = await createProject(owner, { name: 'Glow Co. fulfillment', key: 'BTGC' });
    await org.query(`update pm.projects set crm_customer_id = $2 where id = $1`, [made.id, customer!.id]);
    project = { id: made.id, name: made.name, crmCustomerId: customer!.id };
    const [site] = await org.query<{ id: string }>(
      `insert into pulse.sites (org_id, code, name, timezone) values ($1, 'MAIN', 'Main', 'America/Chicago') returning id::text as id`,
      [org.orgId],
    );
    const [type] = await org.query<{ id: string }>(
      `insert into pulse.job_types (org_id, code, name) values ($1, 'FUL', 'Fulfillment') returning id::text as id`,
      [org.orgId],
    );
    const [glow] = await org.query<{ id: string }>(
      `insert into pulse.clients (org_id, code, name, core_customer_id) values ($1, 'GLOW', 'The Glow Co.', $2) returning id::text as id`,
      [org.orgId, customer!.id],
    );
    const [other] = await org.query<{ id: string }>(
      `insert into pulse.clients (org_id, code, name) values ($1, 'OTHR', 'Someone else') returning id::text as id`,
      [org.orgId],
    );
    const job = async (client: string, number: string) =>
      (
        await org.query<{ id: string }>(
          `insert into pulse.jobs (org_id, number, name, client_id, job_type_id, site_id, status) values ($1, $2, $3, $4, $5, $6, 'active') returning id::text as id`,
          [org.orgId, number, `Job ${number}`, client, type!.id, site!.id],
        )
      )[0]!.id;
    glowJob = await job(glow!.id, 'J-1003');
    await job(other!.id, 'J-2001');
  }, 120_000);

  afterAll(async () => {
    if (org) {
      for (const table of [
        'core.record_links',
        'pulse.jobs',
        'pulse.clients',
        'pulse.job_types',
        'pulse.sites',
        'core.customers',
      ]) {
        await org.query(`delete from ${table} where org_id = $1`, [org.orgId]).catch(() => undefined);
      }
      await org.destroy();
    }
  });

  it('lists the project client’s open jobs to link', async () => {
    const found = await pulse.searchPulseJobs(owner, {
      purpose: 'related',
      customerId: project.crmCustomerId,
    });
    expect(found.available).toBe(true);
    expect(found.available ? found.jobs.map((job) => job.number) : []).toEqual(['J-1003']);
    const all = await pulse.searchPulseJobs(owner, { purpose: 'related' });
    expect(all.available ? all.jobs.map((job) => job.number).sort() : []).toEqual(['J-1003', 'J-2001']);
  });

  it('the Profit strip reads the linked job', async () => {
    const before = await pulse.pulseProfit(owner, project);
    expect(before.available).toBe(true);
    expect(before.jobs).toEqual([]);
    expect(before.projectId).toBe(project.id);
    await links.linkRecord(
      owner,
      { type: 'pm_project', id: project.id },
      { type: 'pulse_job', id: glowJob },
      'related',
      { title: 'J-1003 Job J-1003' },
    );
    const after = await pulse.pulseProfit(owner, project);
    expect(after.jobs.map((job) => job.number)).toEqual(['J-1003']);
  });
});
