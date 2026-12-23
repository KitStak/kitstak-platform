import { ok } from 'node:assert/strict';
import type { PoolClient } from 'pg';
import { isUuid } from '../src/programs/executor';

type DemoLogin = (
  c: PoolClient,
  maya: string,
  account: 'operator' | 'viewer' | 'finance',
  alias: string,
) => Promise<string>;

// Called inside the guarded CI clone transaction before role backfill. Require
// the seeded reporting line and site scopes. Do not create or change Crew roles.
export async function crewRecords(c: PoolClient, maya: string, demoLogin: DemoLogin) {
  const supervisor = await demoLogin(c, maya, 'operator', 'crew-supervisor');
  const viewer = await demoLogin(c, maya, 'viewer', 'crew-viewer');
  const payroll = await demoLogin(c, maya, 'finance', 'crew-payroll');

  async function first(sql: string, values: string[]) {
    const { rows } = await c.query<{ id: string }>(sql + ' order by 1 limit 1', values);
    const id = rows[0]?.id;
    ok(isUuid(id), 'Missing seeded Crew time card fixture');
    return id;
  }

  const personId = await first(
    `select p.id from crew.people p
      join core.organization o on o.id=p.org_id and o.slug='northwind-robotics'
      join crew.member_roles owner on owner.org_id=p.org_id and owner.user_id=$1 and owner.role='owner'
      join crew.people lead on lead.id=p.lead_person_id and lead.org_id=p.org_id and lead.deleted_at is null
      join core."user" u on u.id=lead.user_id and u.email='ethan@northwind-robotics.example'
      join crew.member_roles r on r.org_id=p.org_id and r.user_id=u.id and r.role='lead'
      where p.deleted_at is null and p.status='active' and p.user_id is null`,
    [maya],
  );
  const personAtSite = (visible: boolean) =>
    first(
      `select p.id from crew.people p
        join core.organization o on o.id=p.org_id and o.slug='kitstak'
        join crew.member_roles r on r.org_id=p.org_id and r.user_id=$1 and r.role='supervisor'
        join crew.member_roles v on v.org_id=p.org_id and v.user_id=$2 and v.role='viewer'
        join crew.member_roles f on f.org_id=p.org_id and f.user_id=$3 and f.role='payroll'
        where p.deleted_at is null and p.status='active' and p.user_id is null
        and (p.home_site_id=any(r.site_ids))=$4`,
      [supervisor, viewer, payroll, String(visible)],
    );
  // Each clone must prove that these fixed IDs are absent before probing any
  // attachment, payroll export, import report or agency. Never load a file's contents.
  const missingFileId = 'ce000000-0000-4000-8000-000000000001';
  const missingPayrollId = 'ce000000-0000-4000-8000-000000000002';
  const missingBatchId = 'ce000000-0000-4000-8000-000000000003';
  const missingAgencyId = 'ce000000-0000-4000-8000-000000000004';
  const absent = await c.query(
    `select 1 where not exists(select from core.document_files where id=$1)
       and not exists(select from crew.payroll_exports where id=$2)
       and not exists(select from crew.import_batches where id=$3)
       and not exists(select from core.vendors where id=$4)`,
    [missingFileId, missingPayrollId, missingBatchId, missingAgencyId],
  );
  ok(absent.rowCount === 1, 'Unexpected Crew download fixture collision');
  return {
    personId,
    visiblePersonId: await personAtSite(true),
    hiddenPersonId: await personAtSite(false),
    missingFileId,
    missingPayrollId,
    missingBatchId,
    missingAgencyId,
  };
}
