/**
 * Changing a Projects link a job already has is a link write (CR-4, F-127): "Count its time"
 * (`setLinkImportsTime`) and unlink (`removeJobLink`) need Projects at full access, on the server
 * as well as on Connected apps. A view only or locked Projects keeps the link as it is. Other
 * apps' links are unchanged. Skipped when no database answers.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestOrg, databaseReady, type TestOrg } from '@/test/db';
import { programsRouteMissing } from '@/features/programs/server/programs-route';
import type { DomainContext } from './_shared';
import { createClient, createJob, removeJobLink, setLinkImportsTime } from './test-exports';

const ready = await databaseReady();

const REFUSED = /KitStak Projects is not active on your plan right now, so its links cannot be changed/;

describe.skipIf(!ready)('F-127: a Projects link changes only at full access to Projects', () => {
  let org: TestOrg;
  let owner: DomainContext;
  let jobId: string;
  let projectLink: string;
  let taskLink: string;
  let dealLink: string;

  const link = async (targetType: string, targetId: string, importsTime = false): Promise<string> => {
    const [row] = await org.query<{ id: string }>(
      `insert into pulse.job_links (org_id, job_id, target_type, target_id, imports_time, cached_title)
       values ($1, $2, $3, $4, $5, $6) returning id`,
      [org.orgId, jobId, targetType, targetId, importsTime, `${targetType} ${targetId.slice(-2)}`],
    );
    return row!.id;
  };
  const linkRow = async (id: string) =>
    (
      await org.query<{ imports_time: boolean }>(
        `select imports_time from pulse.job_links where org_id = $1 and id = $2`,
        [org.orgId, id],
      )
    )[0] ?? null;

  beforeAll(async () => {
    org = await createTestOrg('pulse-link-change');
    owner = await org.member('owner', 'Link Change Owner');
    // Pulse and CRM active, Projects a trial that ended (view only).
    await org.query(
      `insert into core.entitlements (org_id, module, status, source, current_period_end)
       values ($1, 'pulse', 'active', 'manual', null), ($1, 'crm', 'active', 'manual', null),
              ($1, 'projects', 'trialing', 'trial', now() - interval '2 days')`,
      [org.orgId],
    );
    const client = await createClient(owner, { name: 'Link Change Client' });
    const job = await createJob(owner, { name: 'Link change job', clientId: client.id, status: 'active' });
    jobId = job.id;
    // Links made while each app was at full access.
    projectLink = await link('pm_project', '00000000-0000-4000-8000-0000000000e1', true);
    taskLink = await link('pm_task', '00000000-0000-4000-8000-0000000000e2');
    dealLink = await link('crm_deal', '00000000-0000-4000-8000-0000000000e3');
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await org?.destroy();
  });

  it('refuses Count its time while Projects is view only, and keeps the setting', async () => {
    await expect(setLinkImportsTime(owner, projectLink, false)).rejects.toThrow(REFUSED);
    expect(await linkRow(projectLink)).toEqual({ imports_time: true });
  });

  it('refuses to unlink a project or a task while Projects is view only, and keeps both', async () => {
    await expect(removeJobLink(owner, projectLink)).rejects.toThrow(REFUSED);
    await expect(removeJobLink(owner, taskLink)).rejects.toThrow(REFUSED);
    expect(await linkRow(projectLink)).not.toBeNull();
    expect(await linkRow(taskLink)).not.toBeNull();
  });

  it('still unlinks a record of an app at full access', async () => {
    await removeJobLink(owner, dealLink);
    expect(await linkRow(dealLink)).toBeNull();
  });

  it('refuses both while Projects is locked', async () => {
    await org.query(`delete from core.entitlements where org_id = $1 and module = 'projects'`, [org.orgId]);
    await expect(setLinkImportsTime(owner, projectLink, false)).rejects.toThrow(REFUSED);
    await expect(removeJobLink(owner, projectLink)).rejects.toThrow(REFUSED);
    expect(await linkRow(projectLink)).toEqual({ imports_time: true });
  });

  it('allows both once Projects is active again', async () => {
    await org.query(
      `insert into core.entitlements (org_id, module, status, source, current_period_end)
       values ($1, 'projects', 'active', 'manual', null)`,
      [org.orgId],
    );
    await setLinkImportsTime(owner, projectLink, false);
    expect(await linkRow(projectLink)).toEqual({ imports_time: false });
    await removeJobLink(owner, projectLink);
    expect(await linkRow(projectLink)).toBeNull();
  });
});

describe.skipIf(!ready)('F-127: the program pages answer a real 404 while Projects is locked', () => {
  let locked: TestOrg;
  let viewOnly: TestOrg;
  let lockedOwner: DomainContext;
  let viewOnlyOwner: DomainContext;

  beforeAll(async () => {
    locked = await createTestOrg('pulse-programs-locked');
    lockedOwner = await locked.member('owner', 'Locked Owner');
    viewOnly = await createTestOrg('pulse-programs-view');
    viewOnlyOwner = await viewOnly.member('owner', 'View Only Owner');
    // Pulse active in both; Projects never bought in one, a trial that ended in the other.
    await locked.query(
      `insert into core.entitlements (org_id, module, status, source, current_period_end)
       values ($1, 'pulse', 'active', 'manual', null)`,
      [locked.orgId],
    );
    await viewOnly.query(
      `insert into core.entitlements (org_id, module, status, source, current_period_end)
       values ($1, 'pulse', 'active', 'manual', null),
              ($1, 'projects', 'trialing', 'trial', now() - interval '2 days')`,
      [viewOnly.orgId],
    );
    vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await locked?.destroy();
    await viewOnly?.destroy();
  });

  it('is missing for the list and a program page while Projects is locked', async () => {
    expect(await programsRouteMissing(lockedOwner, '/programs')).toBe(true);
    expect(await programsRouteMissing(lockedOwner, '/programs?month=2026-11')).toBe(true);
    expect(await programsRouteMissing(lockedOwner, '/programs/GLOVE')).toBe(true);
    expect(await programsRouteMissing(lockedOwner, '/programs/GLOVE?tab=days')).toBe(true);
  });

  it('leaves every other page alone', async () => {
    expect(await programsRouteMissing(lockedOwner, '/programsx')).toBe(false);
    expect(await programsRouteMissing(lockedOwner, '/jobs')).toBe(false);
    expect(await programsRouteMissing(lockedOwner, '/')).toBe(false);
  });

  it('shows the pages while Projects is view only', async () => {
    expect(await programsRouteMissing(viewOnlyOwner, '/programs')).toBe(false);
    expect(await programsRouteMissing(viewOnlyOwner, '/programs/GLOVE')).toBe(false);
  });
});
