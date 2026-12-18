/** Compare the approval day with actual eligible site weeks in the seeded database. */
import { randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, expect, it } from 'vitest';
import { lastAgencyApprovalDay } from './hours';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 1500 });
afterAll(() => pool.end());

async function latestApproval() {
  if (!process.env.DATABASE_URL) return;
  const probe = await pool.query("select to_regclass('crew.week_approvals') is not null as installed");
  if (!probe.rows[0]?.installed) return;
  const { rows } = await pool.query<{ org_id: string; approved_at: Date }>(
    `select a.org_id, a.approved_at
       from crew.time_days d
       join crew.people p on (p.org_id, p.id) = (d.org_id, d.person_id)
       join core.vendors v on (v.org_id, v.id) = (d.org_id, p.agency_vendor_id)
       join crew.week_approvals a on (a.org_id, a.site_id, a.week_start) = (d.org_id, d.site_id, d.week_start)
      where not p.is_sample and d.worked_minutes > 0 and a.status = 'approved'
      order by a.approved_at desc nulls last limit 1`,
  );
  return rows[0];
}

const approval = await latestApproval();

it.skipIf(!approval)(
  'returns the agency approval day in Ledger’s timezone only for its workspace',
  async () => {
    const db = drizzle(pool);
    for (const timezone of ['Pacific/Honolulu', 'Pacific/Kiritimati']) {
      const expected = new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(approval!.approved_at);
      expect(await lastAgencyApprovalDay(db, { orgId: approval!.org_id, timezone })).toBe(expected);
      expect(await lastAgencyApprovalDay(db, { orgId: randomUUID(), timezone })).toBeNull();
    }
  },
);
