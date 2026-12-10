/**
 * The Portal Crew tile counts against a real Postgres (DATABASE_URL). The fake db in reads.test.ts
 * cannot see SQL type errors, and one ("date >= integer", a bare number bound next to a date) once
 * made the tile fall back to its plain tagline. Skipped when the database or the crew schema is not
 * there. Read only.
 *
 * Proves: the summary comes back available for the seeded kitstak org, the waiting week count equals
 * the same count worked out here in plain SQL, and the 62 day window is applied.
 */
import { afterAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { getPortalSummary, WAITING_WEEKS_BACK } from './portal';
import type { BridgeExecutor } from './executor';

const url = process.env.DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5544/kitstak_crewledger';
const pool = new pg.Pool({ connectionString: url, max: 2, connectionTimeoutMillis: 1500 });
const db = drizzle(pool) as unknown as BridgeExecutor;

async function findOrg(): Promise<string | null> {
  try {
    const { rows } = await pool.query<{ ok: boolean }>(
      "select to_regclass('crew.week_approvals') is not null as ok",
    );
    if (rows[0]?.ok !== true) return null;
    const org = await pool.query<{ id: string }>(
      `select o.id from core.organization o where exists (select 1 from crew.sites s where s.org_id = o.id) order by o.slug = 'kitstak' desc limit 1`,
    );
    return org.rows[0]?.id ?? null;
  } catch {
    return null;
  }
}

const orgId = await findOrg();

afterAll(async () => {
  await pool.end();
});

describe.skipIf(!orgId)('Portal Crew tile on a real database', () => {
  it('returns live counts, not a failure', async () => {
    const now = new Date();
    const summary = await getPortalSummary(db, { orgId: orgId!, now });
    expect(summary).toMatchObject({ available: true });
    if (!summary.available) return;
    const { rows } = await pool.query<{ n: number }>(
      `select count(*)::int as n from (
         select distinct d.site_id, d.week_start
           from crew.time_days d
           join crew.sites s on s.org_id = d.org_id and s.id = d.site_id
           left join crew.week_approvals a on a.org_id = d.org_id and a.site_id = d.site_id and a.week_start = d.week_start
          where d.org_id = $1
            and d.week_start + 7 <= ($2::timestamptz at time zone s.timezone)::date
            and d.week_start >= ($2::timestamptz at time zone s.timezone)::date - $3::int
            and (a.org_id is null or a.status <> 'approved')) w`,
      [orgId, now.toISOString(), WAITING_WEEKS_BACK * 7 + 6],
    );
    expect(summary.weeksToApprove).toBe(rows[0]?.n ?? 0);
    expect(summary.onSiteNow).toBeGreaterThanOrEqual(0);
  });

  it('a date far in the past still answers (window math stays a date)', async () => {
    const summary = await getPortalSummary(db, { orgId: orgId!, now: new Date('2020-01-15T12:00:00Z') });
    expect(summary).toMatchObject({ available: true, weeksToApprove: 0 });
  });
});
