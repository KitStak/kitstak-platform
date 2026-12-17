/** T-11. Real Crew approval, bridge, Pulse calculation and reversal on a disposable org. */
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createTestOrg, databaseReady } from '@/test/db';

// Fixture setup and teardown use the local test owner. The domain can run as the restricted service.
if (process.env.T11_PULSE_TEST_URL) {
  const runtime = new URL(process.env.T11_PULSE_TEST_URL);
  const owner = new URL(process.env.DATABASE_URL!);
  if (
    !['localhost', '127.0.0.1'].includes(runtime.hostname) ||
    runtime.host !== owner.host ||
    runtime.pathname !== owner.pathname ||
    runtime.username !== 'kitstak_pulse'
  )
    throw Error('A restricted login for the same disposable local database is required');
  vi.stubEnv('DATABASE_URL', runtime.href);
}
const settings = await import('./settings');
const ready = await databaseReady();
const { createSite, createClient, createJob, updateSettings, runCrewSync } = await import('./test-exports');

it.skipIf(!ready)(
  'costs only opted-in approved Crew job minutes and reverses them on reopen',
  async () => {
    const org = await createTestOrg('labor-flow');
    try {
      const owner = await org.member('owner');
      const site = await createSite(owner, {
        code: 'T11',
        name: 'Assembly',
        timezone: 'UTC',
        isDefault: true,
      });
      const client = await createClient(owner, { name: 'Fixture client' });
      const job = await createJob(owner, { name: 'Assembly', clientId: client.id, status: 'active' });
      await updateSettings(owner, { defaultLoadedRateCents: 3001 });
      const siteId = randomUUID();
      const person = randomUUID();
      const day = new Date(Date.now() - 14 * 86400000).toISOString().slice(0, 10);
      await org.query(
        "insert into crew.sites(id, org_id, code, name, timezone, week_start, pulse_site_id) values ($1,$2,'T11','Assembly','UTC',0,$3)",
        [siteId, org.orgId, site.id],
      );
      await org.query(
        "insert into crew.people(id,org_id,number,first_name,last_name,home_site_id) values ($1,$2,'101','Test','Operator',$3)",
        [person, org.orgId, siteId],
      );
      const args = [org.orgId, siteId, person, day];
      await org.query(
        'insert into crew.time_days(org_id,site_id,person_id,work_date,week_start,regular_minutes,worked_minutes) values ($1,$2,$3,$4,$4,120,120)',
        args,
      );
      await org.query(
        `insert into crew.time_segments(org_id,site_id,person_id,work_date,start_at,end_at,kind,minutes,pulse_job_id)
      values ($1,$2,$3,$4,$4::date,$4::date + interval '90 minutes','work',90,$5),
      ($1,$2,$3,$4,$4::date + interval '90 minutes',$4::date + interval '120 minutes','work',30,null)`,
        [...args, job.id],
      );
      await org.query(
        "insert into crew.week_approvals(org_id,site_id,week_start,hours_hash,approved_at) values ($1,$2,$3,'test',now() - interval '1 day')",
        [org.orgId, siteId, day],
      );
      const sync = () => runCrewSync(owner, 'manual');
      const lines = () =>
        org.query(
          "select hours::text, labor_cost_cents::text as cents, version from pulse.production_entries where org_id=$1 and job_id=$2 and deleted_at is null and source='crew'",
          [org.orgId, job.id],
        );
      expect(await sync()).toMatchObject({ status: 'ok', created: 1, jobLines: null });
      expect(await lines()).toEqual([]);
      await updateSettings(owner, { crewAutoJobHours: true });
      expect(await sync()).toMatchObject({ status: 'ok', jobLines: { created: 0 } });
      await org.query(
        'update crew.week_approvals set approved_at=now(),approve_count=approve_count+1 where org_id=$1',
        [org.orgId],
      );
      // Turning the switch off after the worker read it must veto a pending job write.
      const original = settings.loadSettings;
      const race = vi.spyOn(settings, 'loadSettings').mockImplementationOnce(async (...args) => {
        const snapshot = await original(...args);
        await updateSettings(owner, { crewAutoJobHours: false });
        return snapshot;
      });
      const stopped = await sync();
      race.mockRestore();
      expect(stopped).toMatchObject({ status: 'ok', jobLines: null });
      expect(await lines()).toEqual([]);
      await updateSettings(owner, { crewAutoJobHours: true });
      await org.query(
        'update crew.week_approvals set approved_at=now(),approve_count=approve_count+1 where org_id=$1',
        [org.orgId],
      );
      expect(await sync()).toMatchObject({ status: 'ok', jobLines: { created: 1 } });
      expect(await sync()).toMatchObject({ status: 'ok', jobLines: { created: 0, updated: 0 } });
      expect(await lines()).toEqual([{ hours: '1.50', cents: '4502', version: 1 }]);
      expect(
        await org.query(
          'select paid_hours::text from pulse.paid_hours where org_id=$1 and deleted_at is null',
          [org.orgId],
        ),
      ).toEqual([{ paid_hours: '2.00' }]);
      await org.query(
        "update crew.week_approvals set status='reopened',reopened_at=now(),reopen_reason='Retest' where org_id=$1",
        [org.orgId],
      );
      vi.stubEnv('ENTITLEMENTS_DEV_ALLOW_ALL', '0');
      expect(await sync()).toMatchObject({ status: 'skipped' });
      expect(await lines()).toHaveLength(1);
      await org.query(
        "insert into core.entitlements (org_id,module,status,source) values ($1,'crew','active','manual')",
        [org.orgId],
      );
      expect(await sync()).toMatchObject({ status: 'skipped' });
      expect(await lines()).toHaveLength(1);
      vi.unstubAllEnvs();
      expect(await sync()).toMatchObject({ status: 'ok', removed: 1, jobLines: { removed: 1 } });
      expect(await lines()).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      await org.destroy();
    }
  },
  60000,
);
