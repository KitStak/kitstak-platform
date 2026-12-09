/**
 * The Crew tile on the Portal launcher (docs/crew/SPEC.md 8.7): how many people are clocked in right
 * now and how many site weeks are waiting for approval. Counts only: no names, pay or private fields.
 * Never throws: `{ available: false, reason }` when Crew is not here, on bad input or on any error.
 */
import { sql } from 'drizzle-orm';
import { crewAvailability, isUuid, queryOne, tableExists, type BridgeExecutor } from './executor';
import { BAD_INPUT, FAILED, NOT_INSTALLED } from './shared';
import { getWhoIsOnSite } from './floor';
import type { CrewPortalSummary, CrewUnavailable } from './types';

/** Weeks further back than this are not counted as waiting (Crew Home looks back 8 weeks). */
export const WAITING_WEEKS_BACK = 8;

export async function getPortalSummary(
  db: BridgeExecutor,
  input: { readonly orgId: string; readonly now?: Date },
): Promise<({ readonly available: true } & CrewPortalSummary) | CrewUnavailable> {
  const { orgId } = input;
  if (!isUuid(orgId)) return BAD_INPUT;
  const now = input.now ?? new Date();
  try {
    if (!(await crewAvailability(db)).installed) return NOT_INSTALLED;
    const onSite = await getWhoIsOnSite(db, { orgId, now });
    const [hasDays, hasApprovals] = await Promise.all([
      tableExists(db, 'crew.time_days'),
      tableExists(db, 'crew.week_approvals'),
    ]);
    let weeksToApprove = 0;
    if (hasDays && hasApprovals) {
      // A site week is waiting once it has ended in the site's own time and is not approved.
      const row = await queryOne<{ n: unknown }>(
        db,
        sql`select count(*)::int as n from (
              select distinct d.site_id, d.week_start
                from crew.time_days d
                join crew.sites s on s.org_id = d.org_id and s.id = d.site_id
                left join crew.week_approvals a on a.org_id = d.org_id and a.site_id = d.site_id and a.week_start = d.week_start
               where d.org_id = ${orgId}
                 and d.week_start + 7 <= (${now.toISOString()}::timestamptz at time zone s.timezone)::date
                 and d.week_start >= (${now.toISOString()}::timestamptz at time zone s.timezone)::date - ${WAITING_WEEKS_BACK * 7 + 6}::int
                 and (a.org_id is null or a.status <> 'approved')
            ) waiting`,
      );
      weeksToApprove = Number(row?.n ?? 0) || 0;
    }
    return { available: true, onSiteNow: onSite.available ? onSite.rows.length : 0, weeksToApprove };
  } catch {
    return FAILED;
  }
}
